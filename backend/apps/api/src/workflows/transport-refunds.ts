import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import type { AuditService } from "../common/audit.service";
import type { AccountingService, JournalLineInput } from "../finance/accounting.service";
import type { AuthUser } from "../auth/auth.types";
import { assertBranch, assertPeopleLinksInBranch } from "../auth/record-scope";
import { assertBaseCurrency } from "../finance/base-currency";
import { money, paymentMethod } from "../finance/money";
import { submissionId } from "../common/submission-id";
import { readTransportCancellation, validateTransportOriginals } from "./transport-cancellation-proof";
import { refundKinds, transportReceiptEvidence } from "./transport-refund-proof";
import { transportInvoiceDetails } from "./transport-invoices";

export function transportRefundInput(raw: unknown) {
  const object = (value: unknown, fields: string[]) => {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) throw new BadRequestException("Invalid transport refund fields");
    return value as Record<string, unknown>;
  };
  const input = object(raw, ["reason","method","reviewed","supplierCreditReviewed","lines"]);
  if (input.reviewed !== true || input.supplierCreditReviewed !== true || typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > 1000 || input.reason.includes("\u0000")) throw new BadRequestException("Review customer refunds and the stated supplier cost credit, and provide a reason");
  if (!Array.isArray(input.lines) || !input.lines.length || input.lines.length > 25) throw new BadRequestException("Review every trip in this invoice");
  const lines = input.lines.map(raw => {
    const row = object(raw, ["bookingId","paid","cost","customerFee","supplierFee"]);
    if (typeof row.bookingId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(row.bookingId)) throw new BadRequestException("Select a valid refund trip");
    const amount = (value: unknown) => { if (typeof value !== "string") throw new BadRequestException("Provide reviewed amounts as exact decimal strings"); return money(value).toFixed(2); };
    return { bookingId: row.bookingId, paid: amount(row.paid), cost: amount(row.cost), customerFee: amount(row.customerFee), supplierFee: amount(row.supplierFee) };
  }).sort((a,b) => a.bookingId.localeCompare(b.bookingId));
  if (new Set(lines.map(row => row.bookingId)).size !== lines.length) throw new BadRequestException("Review each refund trip once");
  return { reason: input.reason.trim(), method: paymentMethod(input.method), lines };
}
const authority = (user: AuthUser) => { if (!user.isSuperAdmin) throw new ForbiddenException("Global finance authority is required for transport refunds"); };
const identity = (user: AuthUser, invoiceId: string, key: unknown) => "trc_" + submissionId("transport-refund", [user.id,invoiceId], key).split(":")[1];

export async function recoverTransportRefund(db: PrismaService, user: AuthUser, invoiceId: string, key: unknown) {
  authority(user);
  const record = await db.transportCancellationRecord.findUnique({ where: { id: identity(user,invoiceId,key) } });
  if (!record || record.invoiceId !== invoiceId || record.createdById !== user.id) throw new NotFoundException("Transport refund is not confirmed");
  const result = await transportInvoiceDetails(db,user,invoiceId);
  if (!result.cancellation?.settlement) throw new ConflictException("Transport refund evidence needs review");
  return result;
}

export async function refundTransportInvoice(db: PrismaService, accounting: AccountingService, audit: AuditService, user: AuthUser, invoiceId: string, raw: unknown, key: unknown) {
  authority(user);
  if (process.env.BUSINESS_WRITES_DISABLED && process.env.BUSINESS_WRITES_DISABLED !== "false") throw new ServiceUnavailableException("Business writes are temporarily disabled");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(invoiceId)) throw new BadRequestException("Invalid transport invoice");
  const input = transportRefundInput(raw), id = identity(user,invoiceId,key), requestHash = createHash("sha256").update(JSON.stringify({ invoiceId,...input })).digest("hex");
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id},35))::text`;
    await tx.$queryRaw`SELECT id FROM "TransportInvoice" WHERE id=${invoiceId} FOR UPDATE`;
    const parent = await tx.transportInvoice.findUnique({ where: { id: invoiceId } });
    if (!parent) throw new NotFoundException("Transport invoice unavailable");
    assertBranch(user,parent.branchId);
    await tx.$queryRaw`SELECT id FROM "TransportBooking" WHERE "invoiceId"=${invoiceId} ORDER BY id LIMIT 26 FOR UPDATE`;
    const bookings = await tx.transportBooking.findMany({ where: { invoiceId }, orderBy: { id: "asc" }, take: 26 });
    if (!bookings.length || bookings.length > 25 || bookings.some(row => row.branchId !== parent.branchId || !row.customerId)) throw new ConflictException("Transport invoice trips need review");
    const customers = [...new Set(bookings.map(row => row.customerId!))].sort();
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Customer" WHERE id IN (${Prisma.join(customers)}) ORDER BY id FOR SHARE`);
    const owners = await tx.customer.findMany({ where: { id: { in: customers } }, select: { leadId: true, deletedAt: true } });
    const leads = [...new Set(owners.map(row => row.leadId).filter((id): id is string => !!id))].sort();
    if (leads.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM "Lead" WHERE id IN (${Prisma.join(leads)}) ORDER BY id FOR SHARE`);
    for (const booking of bookings) await assertPeopleLinksInBranch(tx,booking,parent.branchId);
    const invoice = { ...parent,bookings }, saved = await tx.transportCancellationRecord.findUnique({ where: { invoiceId } });
    if (saved) {
      if (saved.id !== id || saved.createdById !== user.id || saved.requestHash !== requestHash) throw new ConflictException("Transport refund already exists or changed; review its saved record");
      return transportInvoiceDetails(tx as PrismaService,user,invoiceId);
    }
    if (await readTransportCancellation(tx,invoice)) throw new ConflictException("Transport invoice is already cancelled");
    if (bookings.some(row => row.foreignPricing != null)) throw new BadRequestException("Quoted transport refunds require a separately reviewed currency settlement");
    await tx.$queryRaw`SELECT id FROM "Branch" WHERE id=${parent.branchId} FOR SHARE`;
    const branch = await tx.branch.findUnique({ where: { id: parent.branchId }, select: { status: true } });
    if (branch?.status !== "ACTIVE" || owners.length !== customers.length || owners.some(row => row.deletedAt)) throw new NotFoundException("Refund customer or branch is unavailable");
    if (bookings.some(row => row.cost.greaterThan(0) && !row.supplierId)) throw new ConflictException("Supplier cost ownership needs review");
    if (bookings.some(row => !["RESERVED","CONFIRMED"].includes(row.status.toUpperCase()))) throw new BadRequestException("Only unstarted transport trips can be cancelled and refunded");
    if (input.lines.length !== bookings.length || input.lines.some(row => !bookings.some(booking => booking.id === row.bookingId))) throw new BadRequestException("Review exactly the invoice's current trips");
    const now = new Date();
    if (parent.date > now) throw new BadRequestException("Refund date cannot precede the transport invoice date");
    await assertBaseCurrency(tx,{ currency: "PKR" });
    const issue = await tx.auditLog.findUnique({ where: { id: invoiceId } });
    if (issue?.action !== "SUBMIT_TRANSPORT_INVOICE" || issue.entity !== "transportInvoice" || issue.userId !== parent.createdById || (issue.after as { fingerprint?: string } | null)?.fingerprint !== parent.fingerprint) throw new ConflictException("Transport issue evidence needs review");
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Receipt" WHERE "transportBookingId" IN (${Prisma.join(bookings.map(row => row.id))}) ORDER BY id FOR SHARE`);
    const journals = await tx.journalEntry.findMany({ where: { module: "transport", sourceId: { in: bookings.map(row => row.id) } }, include: { lines: { include: { account: true } } }, take: 151 });
    if (journals.length > 150 || journals.some(row => row.lines.some(line => line.foreignPricing))) throw new ConflictException("Transport journals require review before a PKR refund");
    const originals = journals.filter(row => ["SALE","COST"].includes(row.kind)); validateTransportOriginals(invoice,originals);
    const receipts = await transportReceiptEvidence(tx,invoice,journals), known = [...originals.map(row => row.id),...receipts.map(row => row.journalId!)];
    if (known.length !== journals.length || journals.some(row => !known.includes(row.id))) throw new ConflictException("Unexpected transport adjustments need review");
    for (const row of input.lines) {
      const booking = bookings.find(booking => booking.id === row.bookingId)!;
      if (!booking.paid.equals(row.paid) || !booking.cost.equals(row.cost)) throw new ConflictException({ code: "TRANSPORT_REFUND_REVIEW_CHANGED",message: "Received amount or supplier cost changed; no refund was recorded. Reload before refunding." });
      if (money(row.customerFee).greaterThan(booking.paid) || money(row.supplierFee).greaterThan(booking.cost)) throw new BadRequestException("Retained customer fee cannot exceed received money; retained supplier cost cannot exceed original cost");
    }
    await tx.transportCancellationRecord.create({ data: { id,invoiceId,branchId: parent.branchId,createdById: user.id,date: now,reason: input.reason,method: input.method,requestHash,originalFingerprint: parent.fingerprint } });
    const account = async (code: string) => (await accounting.accountByCode(code,tx)).id;
    for (const [index, row] of input.lines.entries()) {
      const booking = bookings.find(booking => booking.id === row.bookingId)!, lineId = `${id}_${index}`;
      const customerFee = money(row.customerFee), supplierFee = money(row.supplierFee), refund = booking.paid.minus(customerFee);
      await tx.transportCancellationLine.create({ data: { id: lineId,cancellationId: id,bookingId: booking.id,customerId: booking.customerId!,supplierId: booking.supplierId,originalSelling: booking.sellingPrice,originalCost: booking.cost,originalPaid: booking.paid,customerFee,supplierFee,refundAmount: refund,receiptIds: receipts.filter(receipt => receipt.transportBookingId === booking.id).map(receipt => receipt.id).sort() } });
      const post = async (role: keyof typeof refundKinds, lines: JournalLineInput[], originalJournalId?: string) => {
        const journal = await accounting.postJournal({ db: tx,userId: user.id,date: now,memo: `Transport cancellation ${parent.invoiceNumber}: ${role}`,module: "transport",sourceId: booking.id,branchId: parent.branchId,kind: refundKinds[role],lines });
        await tx.transportCancellationJournalLink.create({ data: { lineId,role,journalId: journal.id,originalJournalId } });
      };
      for (const original of originals.filter(journal => journal.sourceId === booking.id)) await post(original.kind === "SALE" ? "SALE_OFFSET" : "COST_OFFSET",original.lines.map(line => ({ accountId: line.accountId,debit: line.credit,credit: line.debit,partyType: line.partyType || undefined,partyId: line.partyId || undefined })),original.id);
      if (customerFee.greaterThan(0)) await post("CUSTOMER_FEE",[{ accountId: await account("1300"),debit: customerFee,credit: 0,partyType: "customer",partyId: booking.customerId! },{ accountId: await account("4400"),debit: 0,credit: customerFee }]);
      if (supplierFee.greaterThan(0)) await post("SUPPLIER_FEE",[{ accountId: await account("5100"),debit: supplierFee,credit: 0 },{ accountId: await account("2100"),debit: 0,credit: supplierFee,partyType: "supplier",partyId: booking.supplierId! }]);
      if (refund.greaterThan(0)) await post("REFUND",[{ accountId: await account("1300"),debit: refund,credit: 0,partyType: "customer",partyId: booking.customerId! },{ accountId: await account(input.method === "BANK" ? "1200" : "1100"),debit: 0,credit: refund }]);
    }
    await tx.transportBooking.updateMany({ where: { id: { in: bookings.map(row => row.id) } }, data: { status: "CANCELLED" } });
    await audit.log({ db: tx,id,userId: user.id,action: "CANCEL_AND_REFUND_TRANSPORT",entity: "TransportInvoice",entityId: invoiceId,after: { version: 2,cancellationId: id,requestHash,cancelledAt: now.toISOString() } });
    return transportInvoiceDetails(tx as PrismaService,user,invoiceId);
  },{ isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,maxWait: 10000,timeout: 30000 });
}
