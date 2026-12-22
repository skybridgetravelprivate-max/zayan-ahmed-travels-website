import { ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { AuthUser } from "../auth/auth.types";
import { assertPeopleLinksInBranch } from "../auth/record-scope";
import { AccountingService } from "../finance/accounting.service";
import { ReceiptOperations } from "../finance/receipt-operations";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { ForeignPartialReceipts } from "../finance/foreign-partial-receipts";
import { foreignOriginalInclude, readForeignSettlementSource } from "../finance/foreign-settlement-sources";
import { readForeignSettlement } from "../finance/foreign-settlement-proof";
import { readForeignLinePricing, type ForeignLineSnapshot } from "../../../../packages/config/foreign-pricing.cjs";
import { assertHotelInvoiceQuotation } from "../reservation/hotel-invoice-quotation";
import { storedPackageFinancials } from "../umrah/stored-package-voucher";
import { pendingPackageVisaReversal, type PackageVisaReversalEvidence } from "../umrah/package-reversal-eligibility";
import { pendingPackageOperationalReversal, type PackageOperationalEvidence } from "../umrah/package-operational-reversal";
import { transportInvoiceDetails } from "./transport-invoices";
import { validateTransportOriginals } from "./transport-cancellation-proof";
import { supplierForeignSource } from "../finance/supplier-foreign-source";
import { lockTicketRefundGroup, assertTicketRefundGroup } from "./group-ticket-refund";

export const cancellationFamilies = { invoice: { table: "ServiceInvoice", field: "serviceInvoiceId" }, ticket: { table: "TicketSale", field: "ticketSaleId" }, hotel: { table: "HotelBooking", field: "hotelBookingId" }, package: { table: "UmrahBooking", field: "bookingId" }, transport: { table: "TransportInvoice", field: "transportBookingId" } } as const;
export type CancellationFamily = keyof typeof cancellationFamilies;
const fail = (): never => { throw new ConflictException("Review original invoice, receipt proofs and unstarted service eligibility"); };
type Unit = { id: string; field: "serviceInvoiceId" | "ticketSaleId" | "hotelBookingId" | "bookingId" | "transportBookingId"; customerId: string; branchId: string; module: string; reference: string; net: Prisma.Decimal; paid: Prisma.Decimal; cost: Prisma.Decimal; revenue: string };
export type CancellationPayout = { id: string; customerId: string; sourceId: string; accountId: string; currency: string; nativeAmount: string; bookedPKR: string; receivedPKR: string; quote: ForeignLineSnapshot | null; date: string };

/** Validate saved source totals and immutable journal/receipt evidence before constructing any offsets. */
export async function partialCancellationSource(tx: Prisma.TransactionClient, user: AuthUser, kind: CancellationFamily, id: string) {
  const family = cancellationFamilies[kind]; if (!family) throw new NotFoundException("Cancellation invoice family unavailable");
  const lockedGroup = kind === "ticket" ? await lockTicketRefundGroup(tx, id) : null;
  await tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(`"${family.table}"`)} WHERE id=${id} FOR UPDATE`);
  const units: Unit[] = [];
  let reference = "", branchId = "";
  let packageVisas: PackageVisaReversalEvidence[] = [];
  let packageOperations: PackageOperationalEvidence[] = [];
  const add = (row: { id: string; customerId: string | null; branchId: string | null }, field: Unit["field"], module: string, ref: string, net: Prisma.Decimal, paid: Prisma.Decimal, cost: Prisma.Decimal, revenue: string) => {
    if (!row.customerId || !row.branchId || net.lte(0) || paid.lt(0) || paid.gt(net) || cost.lt(0)) return fail();
    units.push({ id: row.id, field, module, reference: ref, customerId: row.customerId, branchId: row.branchId, net, paid, cost, revenue });
  };
  if (kind === "invoice") {
    const r = await tx.serviceInvoice.findUniqueOrThrow({ where: { id } }); if (r.status !== "POSTED") return fail();
    add(r, "serviceInvoiceId", r.kind === "VISA" ? "visa" : "service", r.invoiceNumber, r.net, r.paid, r.cost, r.kind === "VISA" ? "4500" : "4600");
    if (await tx.serviceInvoiceLine.findFirst({ where: { invoiceId: id, visaApplicationId: { not: null } }, select: { id: true } })) return fail();
  } else if (kind === "ticket") {
    const r = await tx.ticketSale.findUniqueOrThrow({ where: { id }, include: { refunds: true } });
    if (!["BOOKED", "ISSUED"].includes(r.status) || r.refunds.length) return fail();
    await assertTicketRefundGroup(tx, r, lockedGroup);
    add(r, "ticketSaleId", "ticket", r.ticketNumber ?? r.id, r.net, r.paidAmount, r.cost, "4200");
  } else if (kind === "hotel") {
    const r = await tx.hotelBooking.findUniqueOrThrow({ where: { id } });
    if (r.cancelledAt || !["RESERVED", "CONFIRMED", "BOOKED", "DRAFT", "DEFINITE"].includes(r.status.toUpperCase()) || await tx.hotelStayRoom.findFirst({ where: { segment: { bookingId: id }, OR: [{ checkinAt: { not: null } }, { status: { in: ["CHECKED_IN", "CHECKED_OUT"] } }] }, select: { id: true } })) return fail();
    await assertHotelInvoiceQuotation(tx, r);
    add(r, "hotelBookingId", "reservation", r.bookingNumber, r.net, r.paid, r.cost, "4300");
  } else if (kind === "package") {
    const r = await tx.umrahBooking.findUniqueOrThrow({ where: { id } }), stored = storedPackageFinancials(r.packageComponents);
    if (r.status === "CANCELLED" || r.groupId || !stored || !stored.net.eq(r.net) || !stored.cost.eq(r.cost)) return fail();
    packageVisas = await pendingPackageVisaReversal(tx, id);
    packageOperations = await pendingPackageOperationalReversal(tx, id);
    add(r, "bookingId", "umrah", r.bookingNumber, r.net, r.paid, r.cost, "4100");
  } else {
    const parent = await tx.transportInvoice.findUniqueOrThrow({ where: { id } });
    await tx.$queryRaw`SELECT id FROM "TransportBooking" WHERE "invoiceId"=${id} ORDER BY id FOR UPDATE`;
    const bookings = await tx.transportBooking.findMany({ where: { invoiceId: id }, orderBy: { id: "asc" } });
    if (!bookings.length || bookings.length > 25 || bookings.some(b => !["RESERVED", "CONFIRMED"].includes(b.status.toUpperCase()))) return fail();
    await transportInvoiceDetails(tx as never, user, id);
    const originals = await tx.journalEntry.findMany({ where: { module: "transport", sourceId: { in: bookings.map(b => b.id) }, kind: { in: ["SALE", "COST"] } }, include: { lines: { include: { account: true } } } });
    validateTransportOriginals({ ...parent, bookings }, originals);
    reference = parent.invoiceNumber; branchId = parent.branchId;
    for (const b of bookings) add(b, "transportBookingId", "transport", b.bookingNumber, b.sellingPrice, b.paid, b.cost, "4400");
  }
  if (!units.length || units.length > 25) return fail();
  reference ||= units[0].reference; branchId ||= units[0].branchId;
  if (units.some(u => u.branchId !== branchId)) return fail();
  const seq = new SequenceService(tx as never), audit = new AuditService(tx as never), accounting = new AccountingService(tx as never, seq, audit), receipts = new ReceiptOperations(tx as never, seq, audit, accounting), partials = new ForeignPartialReceipts(tx as never, seq, audit, accounting);
  const payout: CancellationPayout[] = [], originals = [], verifiedSettlements = new Set<string>();
  let latest = new Date(0), net = new Prisma.Decimal(0), paid = new Prisma.Decimal(0);
  for (const unit of units) {
    await assertPeopleLinksInBranch(tx, { customerId: unit.customerId }, branchId);
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"customer:" + unit.customerId}, 1))::text`;
    if (["ticketSaleId", "hotelBookingId", "transportBookingId"].includes(unit.field) && await tx.packageComponentLink.findFirst({ where: { [unit.field]: unit.id }, select: { id: true } })) return fail();
    const modules = unit.module === "ticket" ? ["ticket", "tickets"] : unit.module === "reservation" ? ["reservation", "hotel"] : [unit.module];
    const entries = await tx.journalEntry.findMany({ where: { sourceId: unit.id, module: { in: modules } }, include: { lines: { include: foreignOriginalInclude } }, take: 1001 });
    const sale = entries.filter(j => j.kind === "SALE"), cost = entries.filter(j => j.kind === "COST");
    if (sale.length !== 1 || cost.length !== (unit.cost.gt(0) ? 1 : 0) || entries.length > 1000) return fail();
    for (const entry of [...sale, ...cost]) {
      if (entry.status !== "POSTED" || entry.branchId !== branchId || entry.reversedOfId || !entry.lines.reduce((s,l) => s.plus(l.debit).minus(l.credit), new Prisma.Decimal(0)).isZero()) return fail();
      const isSale = entry.kind === "SALE", value = isSale ? unit.net : unit.cost;
      const debitCode = isSale ? "1300" : "5100", creditCode = isSale ? unit.revenue : "2100";
      if (!entry.lines.filter(l => l.account.code === debitCode).reduce((s,l) => s.plus(l.debit), new Prisma.Decimal(0)).eq(value) || !entry.lines.filter(l => l.account.code === creditCode).reduce((s,l) => s.plus(l.credit), new Prisma.Decimal(0)).eq(value)) return fail();
      for (const line of entry.lines) {
        const debit = line.account.code === debitCode && line.debit.gt(0) && line.credit.isZero(), credit = line.account.code === creditCode && line.credit.gt(0) && line.debit.isZero();
        if (!debit && !credit) return fail();
        if (isSale && debit && (line.partyType !== "customer" || line.partyId !== unit.customerId)) return fail();
        if (!isSale && credit && (line.partyType !== "supplier" || !line.partyId)) return fail();
        if (((isSale && credit) || (!isSale && debit)) && (line.partyId || line.partyType)) return fail();
        const q = line.foreignPricing == null ? null : readForeignLinePricing(line.foreignPricing);
        if (line.foreignPricing != null && (!q || q.baseAmount !== line.debit.plus(line.credit).toFixed(2))) return fail();
      }
      if (entry.date > latest) latest = entry.date;
      originals.push(entry);
    }
    const ar = sale[0].lines.filter(l => l.account.code === "1300");
    const quoted = ar.find(l => { const q = readForeignLinePricing(l.foreignPricing); return q && q.currency !== "PKR"; });
    if (quoted) await readForeignSettlementSource(tx, receipts, user, quoted, true);
    const quotedPayable = cost[0]?.lines.find(l => l.account.code === "2100" && l.foreignPricing != null);
    if (quotedPayable) await supplierForeignSource(tx, quotedPayable);
    const receiptRows = await tx.receipt.findMany({ where: { [unit.field]: unit.id }, include: { foreignAllocations: true, foreignPartialReceipt: true }, take: 1001 });
    const receiptJournals = await tx.journalEntry.findMany({ where: { id: { in: receiptRows.flatMap(r => r.journalId ? [r.journalId] : []) } }, include: { lines: { include: { account: true } } } });
    if (receiptRows.length > 1000 || !receiptRows.reduce((s,r) => s.plus(r.amount), new Prisma.Decimal(0)).eq(unit.paid)) return fail();
    const represented = new Set<string>();
    for (const line of ar) {
      const q = line.foreignPricing == null ? null : readForeignLinePricing(line.foreignPricing);
      if (!q || q.currency === "PKR") continue;
      const full = await tx.foreignSettlementAllocation.findUnique({ where: { originalJournalLineId: line.id }, include: { receipt: true } });
      const pieces = await tx.foreignPartialReceipt.findMany({ where: { originalJournalLineId: line.id }, include: { receipt: true }, orderBy: { position: "asc" }, take: 1001 });
      if (pieces.length > 1000 || (full && pieces.length)) return fail();
      if (full) {
        if (full.receipt[unit.field] !== unit.id) return fail();
        if (!verifiedSettlements.has(full.settlementId)) { await readForeignSettlement(tx, full.settlementId); verifiedSettlements.add(full.settlementId); }
        represented.add(full.receiptId);
        payout.push({ id: line.id, customerId: unit.customerId, sourceId: unit.id, accountId: line.accountId, currency: q.currency, nativeAmount: full.nativeAmount.toFixed(2), bookedPKR: full.bookedPKR.toFixed(2), receivedPKR: full.receivedPKR.toFixed(2), quote: q, date: full.receipt.date.toISOString() });
      } else if (pieces.length) {
        const last = pieces.at(-1)!, checked = await partials.readInTransaction(tx, last.id);
        if (pieces.some(p => p.receipt[unit.field] !== unit.id)) return fail();
        pieces.forEach(p => represented.add(p.receiptId));
        payout.push({ id: line.id, customerId: unit.customerId, sourceId: unit.id, accountId: line.accountId, currency: q.currency, nativeAmount: checked.calculation.allocatedNativeAmount, bookedPKR: checked.calculation.allocatedBookedPKR, receivedPKR: pieces.reduce((s,p) => s.plus(p.receivedPKR), new Prisma.Decimal(0)).toFixed(2), quote: checked.calculation.after, date: last.date.toISOString() });
      }
    }
    let legacy = new Prisma.Decimal(0);
    for (const receipt of receiptRows) {
      const receiptJournal = receiptJournals.find(j => j.id === receipt.journalId);
      if (receipt.customerId !== unit.customerId || receipt.branchId !== branchId || !receiptJournal || receiptJournal.status !== "POSTED") return fail();
      if (receipt.date > latest) latest = receipt.date;
      if (represented.has(receipt.id)) continue;
      if (receipt.foreignAllocations.length || receipt.foreignPartialReceipt || ar.some(l => { const q = readForeignLinePricing(l.foreignPricing); return q && q.currency !== "PKR"; })) return fail();
      const lines = receiptJournal.lines;
      // Legacy PKR creation used database-now for the receipt and application-now
      // for its journal. Match the accounting day, not incidental milliseconds.
      if (lines.length !== 2 || !lines.some(l => l.account.code === "1300" && l.partyType === "customer" && l.partyId === unit.customerId && l.credit.eq(receipt.amount) && l.debit.isZero()) || !lines.some(l => ["1100", "1200"].includes(l.account.code) && l.debit.eq(receipt.amount) && l.credit.isZero()) || receipt.amount.lte(0) || receiptJournal.branchId !== branchId || receiptJournal.date.toISOString().slice(0,10) !== receipt.date.toISOString().slice(0,10)) return fail();
      if (receiptJournal.date > latest) latest = receiptJournal.date;
      legacy = legacy.plus(receipt.amount); represented.add(receipt.id);
    }
    if (legacy.gt(0)) payout.push({ id: "pkr_" + unit.id, customerId: unit.customerId, sourceId: unit.id, accountId: ar[0].accountId, currency: "PKR", nativeAmount: legacy.toFixed(2), bookedPKR: legacy.toFixed(2), receivedPKR: legacy.toFixed(2), quote: null, date: latest.toISOString() });
    const known = new Set([...sale, ...cost].map(j => j.id).concat(receiptRows.map(r => r.journalId!)));
    if (entries.some(j => !known.has(j.id)) || represented.size !== receiptRows.length) return fail();
    net = net.plus(unit.net); paid = paid.plus(unit.paid);
  }
  if (payout.length > 100) return fail();
  const supplierIds = [...new Set(originals.flatMap(j => j.lines.filter(l => l.partyType === "supplier").map(l => l.partyId!)))].sort();
  if (supplierIds.length) {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Supplier" WHERE id IN (${Prisma.join(supplierIds)}) ORDER BY id FOR UPDATE`);
    if (await tx.supplier.count({ where: { id: { in: supplierIds }, status: "ACTIVE", deletedAt: null } }) !== supplierIds.length) return fail();
  }
  return { kind, id, branchId, reference, units, originals, payout, packageVisas, packageOperations, net: net.toFixed(2), paid: paid.toFixed(2), waivedPKR: net.minus(paid).toFixed(2), latest: latest.toISOString() };
}
