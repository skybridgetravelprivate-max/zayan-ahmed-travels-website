import { money, paymentMethod, type MoneyInput } from "./money";
import { assertBaseCurrency } from "./base-currency";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma, type UmrahBooking, type TicketSale, type HotelBooking, type TransportBooking, type StarBooking, type ServiceInvoice } from "@prisma/client";
import type { AuthUser } from "../auth/auth.types";
import type { PrismaService } from "../common/prisma.service";
import type { SequenceService } from "../common/sequence.service";
import type { AuditService } from "../common/audit.service";
import type { AccountingService } from "./accounting.service";
import { readForeignLinePricing, type ForeignLineSnapshot } from "../../../../packages/config/foreign-pricing.cjs";

export const RECEIPT_SOURCES = ["bookingId", "ticketSaleId", "hotelBookingId", "transportBookingId", "starBookingId", "serviceInvoiceId"] as const;
export type ReceiptSource = typeof RECEIPT_SOURCES[number];
type SourceRows = { bookingId: UmrahBooking; ticketSaleId: TicketSale; hotelBookingId: HotelBooking; transportBookingId: TransportBooking; starBookingId: StarBooking; serviceInvoiceId: ServiceInvoice };
export type ReceiptInput = Partial<Record<ReceiptSource, string>> & { customerId?: string; branchId?: string; amount: MoneyInput; method: string; notes?: string };

export function receiptSubmissionId(userId: string, key: unknown) {
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(key)) throw new BadRequestException("A valid Idempotency-Key is required for receipts");
  return `request_${createHash("sha256").update(`${userId}:${key}`).digest("hex")}`;
}

export function receiptBatchInput(raw: unknown) {
  const object = (value: unknown, allowed: string[]) => {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new BadRequestException("Invalid receipt batch fields");
    return value as Record<string, unknown>;
  };
  const reference = (value: unknown) => {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) throw new BadRequestException("Select the customer, branch and invoice references");
    return value;
  };
  const input = object(raw, ["customerId", "branchId", "amount", "method", "notes", "allocations"]);
  const customerId = reference(input.customerId), branchId = reference(input.branchId), method = paymentMethod(input.method);
  if (input.notes !== undefined && (typeof input.notes !== "string" || input.notes.length > 2000 || input.notes.includes("\u0000"))) throw new BadRequestException("Invalid receipt batch notes");
  if (!Array.isArray(input.allocations) || !input.allocations.length || input.allocations.length > 25) throw new BadRequestException("Choose 1–25 invoice allocations");
  const allocations = input.allocations.map(raw => {
    const row = object(raw, ["source", "sourceId", "amount"]);
    if (!RECEIPT_SOURCES.includes(row.source as ReceiptSource)) throw new BadRequestException("Choose a supported invoice source");
    return { source: row.source as ReceiptSource, sourceId: reference(row.sourceId), amount: money(row.amount, true).toFixed(2) };
  }).sort((a, b) => `${a.source}:${a.sourceId}`.localeCompare(`${b.source}:${b.sourceId}`));
  if (new Set(allocations.map(row => `${row.source}:${row.sourceId}`)).size !== allocations.length) throw new BadRequestException("Each invoice may appear only once");
  const amount = money(input.amount, true);
  if (!amount.equals(allocations.reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0)))) throw new BadRequestException("Allocation amounts must exactly equal the received amount");
  return { customerId, branchId, method, amount: amount.toFixed(2), notes: typeof input.notes === "string" ? input.notes : "", allocations };
}

const batchSelection = { id: true, batchNumber: true, customerId: true, branchId: true, amount: true, method: true, notes: true, createdAt: true, fingerprint: true, createdById: true,
  customer: { select: { fullName: true } }, branch: { select: { name: true } },
  receipts: { orderBy: { receiptNo: "asc" as const }, select: { id: true, receiptNo: true, amount: true, customerId: true, branchId: true, bookingId: true, ticketSaleId: true, hotelBookingId: true, transportBookingId: true, starBookingId: true, serviceInvoiceId: true,
    booking: { select: { bookingNumber: true } }, ticketSale: { select: { ticketNumber: true } }, hotelBooking: { select: { bookingNumber: true } }, transportBooking: { select: { bookingNumber: true } }, serviceInvoice: { select: { invoiceNumber: true } } } } } satisfies Prisma.ReceiptBatchSelect;
const batchId = (userId: string, key: unknown) => "rb_" + receiptSubmissionId(userId, key).slice(8);

function paymentAmount(input: unknown) { return money(input, true); }

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}

function financeAuthority(user: AuthUser) {
  // Matches the existing GlobalFinanceGuard. Creating a booking does not grant finance authority.
  if (!user.isSuperAdmin) throw new ForbiddenException("Finance authorization is required to record payments");
}

function requireReceiptWrites() {
  const disabled = process.env.RECEIPT_WRITES_DISABLED;
  if (disabled && disabled !== "false") throw new ServiceUnavailableException("Receipt writes are temporarily disabled");
}

async function readReceiptBatchRecord(tx: Pick<Prisma.TransactionClient, "receiptBatch" | "auditLog">, id: string) {
  const row = await tx.receiptBatch.findUnique({ where: { id }, select: batchSelection });
  if (!row) throw new NotFoundException("Receipt batch is not confirmed");
  if (!row.receipts.length || row.receipts.length > 25 || !row.amount.equals(row.receipts.reduce((sum, child) => sum.plus(child.amount), new Prisma.Decimal(0))) || row.receipts.some(child => child.amount.lessThanOrEqualTo(0) || child.customerId !== row.customerId || child.branchId !== row.branchId || RECEIPT_SOURCES.filter(field => child[field]).length !== 1)) throw new ConflictException("Receipt batch needs accounting review");
  const allocations = row.receipts.map(child => { const source = RECEIPT_SOURCES.find(field => child[field])!; return { source, sourceId: child[source]!, amount: child.amount.toFixed(2) }; }).sort((a, b) => `${a.source}:${a.sourceId}`.localeCompare(`${b.source}:${b.sourceId}`));
  const { fingerprint, createdById, ...publicRow } = row;
  const hash = createHash("sha256").update(JSON.stringify({ customerId: row.customerId, branchId: row.branchId, method: row.method, amount: row.amount.toFixed(2), notes: row.notes ?? "", allocations })).digest("hex");
  const proof = await tx.auditLog.findUnique({ where: { id } });
  if (hash !== fingerprint || proof?.action !== "CREATE_RECEIPT_BATCH" || proof.entity !== "ReceiptBatch" || proof.userId !== createdById || (proof.after as { fingerprint?: string } | null)?.fingerprint !== fingerprint) throw new ConflictException("Receipt batch posting evidence needs accounting review");
  const reviewed = !!await tx.auditLog.findFirst({ where: { action: "REVIEW_RECEIPT_BATCH", entity: "ReceiptBatch", entityId: id } });
  return { ...publicRow, reviewed };
}

export async function receiptBatchDetails(db: PrismaService, user: AuthUser, id: string) {
  financeAuthority(user);
  if (!/^rb_[a-f0-9]{64}$/.test(id)) throw new BadRequestException("Invalid receipt batch reference");
  return db.$transaction(tx => readReceiptBatchRecord(tx, id), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

export class ReceiptOperations {
  constructor(private prisma: PrismaService, private seq: SequenceService, private audit: AuditService, private accounting: AccountingService) {}

  private async batchResult(tx: Prisma.TransactionClient, id: string) {
    return readReceiptBatchRecord(tx, id);
  }

  async batchSubmission(user: AuthUser, key: unknown) {
    financeAuthority(user);
    return this.prisma.$transaction(tx => this.batchResult(tx, batchId(user.id, key)), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async batchHistory(query: { page?: string; q?: string }, user: AuthUser) {
    financeAuthority(user);
    const page = Number(query.page || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || (query.q !== undefined && (typeof query.q !== "string" || query.q.length > 100))) throw new BadRequestException("Use a valid receipt batch page and search");
    const where = query.q ? { batchNumber: { contains: query.q, mode: "insensitive" as const } } : {};
    return this.prisma.$transaction(async tx => {
      const total = await tx.receiptBatch.count({ where });
      const rows = await tx.receiptBatch.findMany({ where, select: { id: true, batchNumber: true, createdAt: true, amount: true, method: true, customer: { select: { fullName: true } }, branch: { select: { name: true } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * 25, take: 25 });
      return { rows, total, page, pageSize: 25 };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async batchCandidates(query: { customerId?: string; branchId?: string; q?: string }, user: AuthUser) {
    financeAuthority(user);
    if (![query.customerId, query.branchId].every(value => typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value)) || (query.q !== undefined && (typeof query.q !== "string" || query.q.length > 100))) throw new BadRequestException("Choose a customer and branch; keep searches within 100 characters");
    const { customerId, branchId } = query, contains = query.q ? { contains: query.q, mode: "insensitive" as const } : undefined;
    return this.prisma.$transaction(async tx => {
      await assertBaseCurrency(tx, { currency: "PKR" });
      const customer = await tx.customer.findUnique({ where: { id: customerId }, select: { fullName: true, branchId: true, deletedAt: true } });
      const branch = await tx.branch.findUnique({ where: { id: branchId }, select: { name: true, status: true } });
      if (!customer || customer.deletedAt || customer.branchId !== branchId || branch?.status !== "ACTIVE") throw new NotFoundException("Receipt customer or branch unavailable");
      const where = { customerId, branchId }, orderBy = { createdAt: "desc" as const }, take = 51;
      const tickets = await tx.ticketSale.findMany({ where: { ...where, currency: "PKR", status: { notIn: ["CANCELLED", "REISSUED", "REFUNDED"] }, refunds: { none: {} }, ...(contains ? { ticketNumber: contains } : {}) }, select: { id: true, ticketNumber: true, net: true, paidAmount: true }, orderBy, take });
      const hotels = await tx.hotelBooking.findMany({ where: { ...where, cancelledAt: null, status: { not: "CANCELLED" }, ...(contains ? { bookingNumber: contains } : {}) }, select: { id: true, bookingNumber: true, net: true, paid: true }, orderBy, take });
      const trips = await tx.transportBooking.findMany({ where: { ...where, NOT: { status: { in: ["CANCELLED", "CANCELED"], mode: "insensitive" } }, ...(contains ? { bookingNumber: contains } : {}) }, select: { id: true, bookingNumber: true, sellingPrice: true, paid: true }, orderBy, take });
      const packages = await tx.umrahBooking.findMany({ where: { ...where, status: { not: "CANCELLED" }, ...(contains ? { bookingNumber: contains } : {}) }, select: { id: true, bookingNumber: true, net: true, paid: true }, orderBy, take });
      const services = await tx.serviceInvoice.findMany({ where: { ...where, status: "POSTED", kind: { in: ["GENERAL", "VISA"] }, ...(contains ? { invoiceNumber: contains } : {}) }, select: { id: true, invoiceNumber: true, kind: true, net: true, paid: true }, orderBy: { date: "desc" }, take });
      const rows: { source: ReceiptSource; sourceId: string; number: string; outstanding: string }[] = [];
      const add = (source: ReceiptSource, sourceId: string, number: string, net: Prisma.Decimal, paid: Prisma.Decimal) => { const balance = net.minus(paid); if (balance.greaterThan(0)) rows.push({ source, sourceId, number, outstanding: balance.toFixed(2) }); };
      for (const row of tickets.slice(0, 50)) add("ticketSaleId", row.id, row.ticketNumber || "Unnumbered ticket", row.net, row.paidAmount);
      for (const row of hotels.slice(0, 50)) add("hotelBookingId", row.id, row.bookingNumber, row.net, row.paid);
      for (const row of trips.slice(0, 50)) add("transportBookingId", row.id, row.bookingNumber, row.sellingPrice, row.paid);
      for (const row of packages.slice(0, 50)) add("bookingId", row.id, row.bookingNumber, row.net, row.paid);
      for (const row of services.slice(0, 50)) add("serviceInvoiceId", row.id, `${row.invoiceNumber} (${row.kind === "VISA" ? "Visa" : "General"})`, row.net, row.paid);
      return { customer: customer.fullName, branch: branch.name, rows, truncated: [tickets, hotels, trips, packages, services].some(rows => rows.length > 50) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async createBatch(raw: unknown, user: AuthUser, key: unknown) {
    financeAuthority(user); requireReceiptWrites();
    const input = receiptBatchInput(raw), id = batchId(user.id, key);
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 33))::text`;
      const saved = await tx.receiptBatch.findUnique({ where: { id } });
      const proof = await tx.auditLog.findUnique({ where: { id } });
      if (saved || proof) {
        if (!saved || saved.fingerprint !== fingerprint || saved.createdById !== user.id || proof?.entity !== "ReceiptBatch" || proof.action !== "CREATE_RECEIPT_BATCH" || (proof.after as { fingerprint?: string } | null)?.fingerprint !== fingerprint) throw new ConflictException("Receipt batch changed or needs review; do not post again");
        return this.batchResult(tx, id);
      }
      await assertBaseCurrency(tx, { currency: "PKR" });
      // Match single receipt lock order: all source rows, then the customer's receipt scope.
      for (const allocation of input.allocations) {
        const source = await this.source(tx, allocation.source, allocation.sourceId);
        if (source.customerId !== input.customerId || source.branchId !== input.branchId) throw new BadRequestException("All allocations must belong to the selected customer and branch");
      }
      await this.lockScope(tx, input.customerId, input.branchId);
      await tx.$queryRaw`SELECT id FROM "Branch" WHERE id=${input.branchId} FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM "Customer" WHERE id=${input.customerId} FOR SHARE`;
      const customer = await tx.customer.findUnique({ where: { id: input.customerId } }), branch = await tx.branch.findUnique({ where: { id: input.branchId } });
      if (!customer || customer.deletedAt || customer.branchId !== input.branchId || branch?.status !== "ACTIVE") throw new NotFoundException("Receipt customer or branch unavailable");
      await tx.receiptBatch.create({ data: { id, batchNumber: await this.seq.next("receipt-batch", "ZAT-RB", tx), fingerprint, createdById: user.id, customerId: input.customerId, branchId: input.branchId, amount: input.amount, method: input.method, notes: input.notes } });
      for (const allocation of input.allocations) {
        const childKey = createHash("sha256").update(`${id}:${allocation.source}:${allocation.sourceId}`).digest("hex");
        await this.createInTransaction(tx, { [allocation.source]: allocation.sourceId, customerId: input.customerId, branchId: input.branchId, amount: allocation.amount, method: input.method, notes: input.notes }, user, childKey, undefined, id);
      }
      await this.audit.log({ db: tx, id, userId: user.id, action: "CREATE_RECEIPT_BATCH", entity: "ReceiptBatch", entityId: id, after: { fingerprint, allocationCount: input.allocations.length } });
      return this.batchResult(tx, id);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 10000, timeout: 30000 });
  }

  async reviewBatch(id: string, acknowledged: boolean, user: AuthUser) {
    financeAuthority(user); requireReceiptWrites();
    if (!/^rb_[a-f0-9]{64}$/.test(id) || acknowledged !== true) throw new BadRequestException("Review every saved allocation before acknowledging the receipt batch");
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ReceiptBatch" WHERE id=${id} FOR UPDATE`;
      const row = await this.batchResult(tx, id);
      const ordered = [...row.receipts].sort((a, b) => {
        const left = this.sourceField(a)!, right = this.sourceField(b)!;
        return `${left}:${a[left]}`.localeCompare(`${right}:${b[right]}`);
      });
      for (const receipt of ordered) { const field = this.sourceField(receipt)!; await this.source(tx, field, receipt[field]!); }
      await this.lockScope(tx, row.customerId, row.branchId);
      for (const receipt of ordered) if (!await tx.auditLog.findFirst({ where: { action: "REVIEW_RECEIPT", entity: "Receipt", entityId: receipt.id } })) await this.audit.log({ db: tx, userId: user.id, action: "REVIEW_RECEIPT", entity: "Receipt", entityId: receipt.id });
      if (!row.reviewed) await this.audit.log({ db: tx, userId: user.id, action: "REVIEW_RECEIPT_BATCH", entity: "ReceiptBatch", entityId: id });
      return { ok: true };
    }, { timeout: 30000 });
  }

  private async lockScope(tx: Prisma.TransactionClient, customerId?: string | null, branchId?: string | null) {
    const scope = customerId ? `customer:${customerId}` : `unallocated:${branchId || "global"}`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 1))::text`;
  }

  private sourceField(body: Partial<Record<ReceiptSource, string | null>>) {
    const selected = RECEIPT_SOURCES.filter(field => body[field]);
    if (selected.length > 1) throw new BadRequestException("A receipt may target only one booking");
    for (const field of selected) if (typeof body[field] !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(body[field]!)) throw new BadRequestException("Invalid receipt booking reference");
    return selected[0];
  }

  private async source(tx: Prisma.TransactionClient, field: ReceiptSource, id: string) {
    const table = { bookingId: "UmrahBooking", ticketSaleId: "TicketSale", hotelBookingId: "HotelBooking", transportBookingId: "TransportBooking", starBookingId: "StarBooking", serviceInvoiceId: "ServiceInvoice" }[field];
    // Identifiers come only from the fixed server map; request identifiers remain bound parameters.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(`"${table}"`)} WHERE id = ${id} FOR UPDATE`);
    if (["ticketSaleId", "hotelBookingId", "transportBookingId"].includes(field) && await tx.packageComponentLink.findFirst({ where: { [field]: id } })) throw new ConflictException("This operational booking is billed through its package; record the receipt on the package");
    if (field === "bookingId") {
      const row = await tx.umrahBooking.findUnique({ where: { id } });
      if (!row) throw new NotFoundException("Booking not found");
      return { id, customerId: row.customerId, branchId: row.branchId, net: row.net, paid: row.paid, module: "umrah", closed: row.status === "CANCELLED",
        read: () => tx.umrahBooking.findUniqueOrThrow({ where: { id } }),
        apply: (paid: Prisma.Decimal) => tx.umrahBooking.update({ where: { id }, data: { paid, balance: row.net.minus(paid), status: row.status === "DRAFT" ? "CONFIRMED" : row.status, workflowStep: ["LEAD", "QUOTATION", "CUSTOMER_CONFIRMATION"].includes(row.workflowStep) ? "ADVANCE_PAYMENT" : row.workflowStep } }) };
    }
    if (field === "ticketSaleId") {
      const row = await tx.ticketSale.findUnique({ where: { id }, include: { refunds: true } });
      if (!row) throw new NotFoundException("Ticket not found");
      await assertBaseCurrency(tx, row);
      return { id, customerId: row.customerId, branchId: row.branchId, net: row.net, paid: row.paidAmount, module: "ticket", closed: ["CANCELLED", "REISSUED", "REFUNDED"].includes(row.status) || row.refunds.length > 0,
        read: () => tx.ticketSale.findUniqueOrThrow({ where: { id } }),
        apply: (paid: Prisma.Decimal) => tx.ticketSale.update({ where: { id }, data: { paidAmount: paid, paymentStatus: paid.equals(row.net) ? "PAID" : "PARTIAL" } }) };
    }
    if (field === "hotelBookingId") {
      const row = await tx.hotelBooking.findUnique({ where: { id } });
      if (!row) throw new NotFoundException("Reservation not found");
      return { id, customerId: row.customerId, branchId: row.branchId, net: row.net, paid: row.paid, module: "reservation", closed: !!row.cancelledAt || row.status === "CANCELLED",
        read: () => tx.hotelBooking.findUniqueOrThrow({ where: { id } }),
        apply: (paid: Prisma.Decimal) => tx.hotelBooking.update({ where: { id }, data: { paid, balance: row.net.minus(paid) } }) };
    }
    if (field === "transportBookingId") {
      const row = await tx.transportBooking.findUnique({ where: { id } });
      if (!row) throw new NotFoundException("Transport booking not found");
      return { id, customerId: row.customerId, branchId: row.branchId, net: row.sellingPrice, paid: row.paid, module: "transport", closed: ["CANCELLED", "CANCELED"].includes(row.status.toUpperCase()),
        read: () => tx.transportBooking.findUniqueOrThrow({ where: { id } }),
        apply: (paid: Prisma.Decimal) => tx.transportBooking.update({ where: { id }, data: { paid, paymentStatus: paid.equals(row.sellingPrice) ? "PAID" : "PARTIAL" } }) };
    }
    if (field === "serviceInvoiceId") {
      const row = await tx.serviceInvoice.findUnique({ where: { id } });
      if (!row) throw new NotFoundException("Service invoice not found");
      await assertBaseCurrency(tx, { currency: "PKR" });
      return { id, customerId: row.customerId, branchId: row.branchId, net: row.net, paid: row.paid, module: row.kind === "VISA" ? "visa" : "service", closed: row.status !== "POSTED" || !["GENERAL", "VISA"].includes(row.kind),
        read: () => tx.serviceInvoice.findUniqueOrThrow({ where: { id } }),
        apply: (paid: Prisma.Decimal) => tx.serviceInvoice.update({ where: { id }, data: { paid } }) };
    }
    const row = await tx.starBooking.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("STAR booking not found");
    return { id, customerId: row.customerId, branchId: row.branchId, net: row.sellingPrice, paid: row.paid, module: "star", closed: ["CANCELLED", "CANCELED"].includes(row.status.toUpperCase()),
      read: () => tx.starBooking.findUniqueOrThrow({ where: { id } }),
      apply: (paid: Prisma.Decimal) => tx.starBooking.update({ where: { id }, data: { paid, paymentStatus: paid.equals(row.sellingPrice) ? "PAID" : "PARTIAL" } }) };
  }

  async create(body: ReceiptInput, user: AuthUser, key?: string) {
    financeAuthority(user);
    requireReceiptWrites();
    return this.prisma.$transaction(tx => this.createInTransaction(tx, body, user, key), { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  /** Read current source totals in one transaction; creation rechecks them under its own lock. */
  async sourceSummary(user: AuthUser, field: string, id: string) {
    financeAuthority(user);
    if (!RECEIPT_SOURCES.includes(field as ReceiptSource) || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new BadRequestException("Invalid receipt source");
    return this.prisma.$transaction(async tx => {
      const row = await this.source(tx, field as ReceiptSource, id);
      const allocated = await tx.receipt.aggregate({ where: { [field]: id }, _sum: { amount: true } });
      const outstanding = row.net.minus(row.paid);
      const reconciled = row.paid.equals(allocated._sum.amount ?? 0);
      return { source: field, sourceId: id, currency: "PKR", total: row.net.toFixed(2), paid: row.paid.toFixed(2), outstanding: outstanding.toFixed(2), canReceive: !row.closed && reconciled && outstanding.greaterThan(0) && !!row.customerId };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10000 });
  }

  private async createInTransaction(tx: Prisma.TransactionClient, body: ReceiptInput, user: AuthUser, key?: string, fingerprint?: string, batchId?: string, foreign?: { date: Date; quotations: ForeignLineSnapshot[] }) {
    const amount = paymentAmount(body.amount);
    paymentMethod(body.method);
    if (body.notes !== undefined && (typeof body.notes !== "string" || body.notes.length > 4000)) throw new BadRequestException("Invalid receipt notes");
    const id = receiptSubmissionId(user.id, key);
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))::text`;
    const field = this.sourceField(body);
    const source = field ? await this.source(tx, field, body[field]!) : undefined;
    if (source && ((body.customerId && body.customerId !== source.customerId) || (body.branchId && body.branchId !== source.branchId))) throw new BadRequestException("Receipt party or branch does not match the booking");
    const customerId = source ? source.customerId : body.customerId;
    const branchId = source ? source.branchId : body.branchId || user.defaultBranchId;
    await this.lockScope(tx, customerId, branchId);
    const existing = await tx.receipt.findUnique({ where: { id } });
    if (existing) {
      if (foreign && existing.date.getTime() !== foreign.date.getTime()) throw new ConflictException("Foreign allocation posting date changed");
      if ((existing.batchId || null) !== (batchId || null) || RECEIPT_SOURCES.some(name => (existing[name] || null) !== (body[name] || null)) || existing.customerId !== (customerId || null) || existing.branchId !== (branchId || null) || !existing.amount.equals(amount) || existing.method !== body.method || existing.notes !== (body.notes ?? null) || (fingerprint && existing.submissionFingerprint !== fingerprint)) throw new ConflictException("Idempotency key was already used for another receipt");
      return existing;
    }
    const scope = customerId ? Prisma.sql`r."customerId" = ${customerId}` : Prisma.sql`r."customerId" IS NULL AND r."branchId" IS NOT DISTINCT FROM ${branchId || null}`;
    const pending = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT r.id FROM "Receipt" r WHERE ${scope} AND (${batchId ?? null}::text IS NULL OR r."batchId" IS DISTINCT FROM ${batchId ?? null}) AND left(r.id, 8) = 'request_' AND NOT EXISTS (SELECT 1 FROM "AuditLog" a WHERE a.action = 'REVIEW_RECEIPT' AND a.entity = 'Receipt' AND a."entityId" = r.id) LIMIT 1`);
    if (pending.length) throw new ConflictException(`Review saved receipt ${pending[0].id} before starting another payment`);
    if (source) {
      if (source.closed || source.net.minus(source.paid).lessThan(amount)) throw new BadRequestException("Receipt exceeds outstanding balance or booking requires review");
      const allocated = await tx.receipt.aggregate({ where: { [field!]: source.id }, _sum: { amount: true } });
      if (!source.paid.equals(allocated._sum.amount ?? 0)) throw new ConflictException("Legacy paid totals require accounting review before adding receipts");
    }
    const journal = await this.accounting.postReceipt({ db: tx, userId: user.id, amount, method: body.method, customerId, branchId, sourceId: source?.id, module: source?.module ?? "accounts", ...(foreign ? { date: foreign.date, nominalQuotations: foreign.quotations } : {}) });
    const receiptNo = await this.seq.next("rec", "ZAT-REC", tx);
    const links = Object.fromEntries(RECEIPT_SOURCES.map(name => [name, body[name] || null]));
    const receipt = await tx.receipt.create({ data: { ...links, id, receiptNo, customerId, branchId, amount, method: body.method, notes: body.notes, journalId: journal.id, submissionFingerprint: fingerprint, batchId, ...(foreign ? { date: foreign.date } : {}) } });
    if (source) await source.apply(source.paid.plus(amount));
    await this.audit.log({ db: tx, userId: user.id, action: "CREATE", entity: "Receipt", entityId: receipt.id });
    return receipt;
  }

  /** Internal settlement workflow only: caller owns the transaction and original line review. */
  async foreignSourceInTransaction(tx: Prisma.TransactionClient, field: ReceiptSource, id: string, user: AuthUser, partial = false) {
    financeAuthority(user); requireReceiptWrites();
    const source = await this.source(tx, field, id);
    await this.lockScope(tx, source.customerId, source.branchId);
    if (source.closed) throw new ConflictException("Source invoice is closed or requires review");
    const receipts = await tx.receipt.findMany({ where: { [field]: id }, select: { amount: true, foreignAllocations: { select: { id: true } }, foreignPartialReceipt: { select: { id: true } } } });
    if (receipts.some(row => !row.foreignAllocations.length && !(partial && row.foreignPartialReceipt)) || !source.paid.equals(receipts.reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0)))) throw new ConflictException("Unassigned historical PKR receipts require review before foreign allocation");
    return { id, customerId: source.customerId, branchId: source.branchId, net: source.net, paid: source.paid, module: source.module };
  }

  async createForeignAllocationInTransaction(tx: Prisma.TransactionClient, body: ReceiptInput, user: AuthUser, key: string, date: Date, rawQuotes: ForeignLineSnapshot[]) {
    financeAuthority(user); requireReceiptWrites();
    const quotations = rawQuotes.map(quote => readForeignLinePricing(quote));
    if (!quotations.length || quotations.length > 100 || quotations.some(quote => !quote) || !quotations.reduce((sum, quote) => sum.plus(quote!.baseAmount), new Prisma.Decimal(0)).equals(money(body.amount, true))) throw new BadRequestException("Foreign allocation must clear complete original quoted lines");
    const receipt = await this.createInTransaction(tx, body, user, key, undefined, undefined, { date, quotations: quotations as ForeignLineSnapshot[] });
    await this.audit.log({ db: tx, userId: user.id, action: "REVIEW_RECEIPT", entity: "Receipt", entityId: receipt.id });
    return receipt;
  }

  /** Trusted typed partial workflow only; zero booked PKR still needs a positive actual-cash proof. */
  async createPartialForeignReceiptInTransaction(tx: Prisma.TransactionClient, body: ReceiptInput, user: AuthUser, id: string, date: Date, journalId: string, fingerprint: string) {
    financeAuthority(user); requireReceiptWrites();
    const amount = money(body.amount), method = paymentMethod(body.method), field = this.sourceField(body);
    if (!field) throw new BadRequestException("A partial foreign receipt must target one invoice");
    const source = await this.source(tx, field, body[field]!);
    await this.lockScope(tx, source.customerId, source.branchId);
    if (source.customerId !== body.customerId || source.branchId !== body.branchId || source.closed || source.net.minus(source.paid).lessThan(amount)) throw new ConflictException("Partial receipt source or outstanding amount changed");
    if (await tx.receipt.findUnique({ where: { id } })) throw new ConflictException("Partial receipt identity already exists; recover the original submission");
    const pending = await tx.$queryRaw<{ id: string }[]>`SELECT r.id FROM "Receipt" r WHERE r."customerId"=${source.customerId} AND left(r.id,8)='request_' AND NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a.action='REVIEW_RECEIPT' AND a.entity='Receipt' AND a."entityId"=r.id) LIMIT 1`;
    if (pending.length) throw new ConflictException("Review the saved receipt before recording another payment");
    const allocated = await tx.receipt.aggregate({ where: { [field]: source.id }, _sum: { amount: true } });
    if (!source.paid.equals(allocated._sum.amount ?? 0)) throw new ConflictException("Source paid totals require accounting review");
    const links = Object.fromEntries(RECEIPT_SOURCES.map(name => [name, name === field ? source.id : null]));
    const receipt = await tx.receipt.create({ data: { ...links, id, receiptNo: await this.seq.next("rec", "ZAT-REC", tx), customerId: source.customerId, branchId: source.branchId, amount, method, date, journalId, submissionFingerprint: fingerprint, notes: "Recorded partial foreign receipt" } });
    await source.apply(source.paid.plus(amount));
    await this.audit.log({ db: tx, userId: user.id, action: "CREATE", entity: "Receipt", entityId: id });
    await this.audit.log({ db: tx, userId: user.id, action: "REVIEW_RECEIPT", entity: "Receipt", entityId: id });
    return receipt;
  }

  async initial<F extends ReceiptSource>(user: AuthUser, body: Record<string, unknown>, key: string | undefined, field: F, amountInput: unknown, create: (tx: Prisma.TransactionClient) => Promise<SourceRows[F]>): Promise<SourceRows[F]> {
    const amount = money(amountInput ?? 0);
    if (amount.isZero()) return this.prisma.$transaction(create, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    requireReceiptWrites();
    paymentAmount(amountInput);
    financeAuthority(user);
    if (!["CASH", "BANK"].includes(String(body.paymentMethod))) throw new BadRequestException("Choose an explicit CASH or BANK method for the initial receipt");
    const id = receiptSubmissionId(user.id, key);
    const fingerprint = createHash("sha256").update(JSON.stringify(canonical({ source: field, payload: body }))).digest("hex");
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))::text`;
      const existing = await tx.receipt.findUnique({ where: { id } });
      if (existing) {
        if (existing.submissionFingerprint !== fingerprint || !existing[field]) throw new ConflictException("Initial payment key was already used for another submission");
        return (await this.source(tx, field, existing[field]!)).read() as unknown as Promise<SourceRows[F]>;
      }
      const booking = await create(tx);
      await this.createInTransaction(tx, { [field]: booking.id, amount, method: String(body.paymentMethod) }, user, key, fingerprint);
      return (await this.source(tx, field, booking.id)).read() as unknown as Promise<SourceRows[F]>;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 10000, timeout: 30000 });
  }

  async review(id: string, acknowledged: boolean, user: AuthUser) {
    financeAuthority(user);
    requireReceiptWrites();
    if (acknowledged !== true) throw new BadRequestException("Review the saved receipt before starting another payment");
    return this.prisma.$transaction(async tx => {
      const receipt = await tx.receipt.findUnique({ where: { id } });
      if (!receipt) throw new NotFoundException();
      const field = this.sourceField(receipt);
      if (field) await this.source(tx, field, receipt[field]!);
      await this.lockScope(tx, receipt.customerId, receipt.branchId);
      if (!await tx.auditLog.findFirst({ where: { action: "REVIEW_RECEIPT", entity: "Receipt", entityId: id } })) await this.audit.log({ db: tx, userId: user.id, action: "REVIEW_RECEIPT", entity: "Receipt", entityId: id });
      return { ok: true };
    });
  }
}
