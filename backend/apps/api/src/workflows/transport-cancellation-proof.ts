import { ConflictException } from "@nestjs/common";
import type { Prisma, TransportBooking, TransportInvoice } from "@prisma/client";
import { money } from "../finance/money";
import { readTransportRefundCancellation } from "./transport-refund-proof";
import { readTransportQuotation } from "./transport-quotation";
import { readForeignLinePricing } from "../../../../packages/config/foreign-pricing.cjs";
import { journalForeignSide } from "../finance/journal-quotation";
import { readFinancialAction } from "../finance/financial-action-proof";

type Invoice = Pick<TransportInvoice, "id" | "branchId" | "fingerprint" | "date"> & { bookings: TransportBooking[] };
type Journal = Prisma.JournalEntryGetPayload<{ include: { lines: { include: { account: true } } } }>;
export type TransportCancellation = { reason: string; cancelledAt: string; accountingDate?: string; settlement?: { method: string; lines: { bookingId: string; originalPaid: string; customerFee: string; supplierFee: string; refundAmount: string; foreign?: { currency: string; nativeRefund: string; roe: string; customerFeeNative: string } }[] } };

export function validateTransportOriginals(invoice: Invoice, journals: Journal[]) {
  const fail = () => { throw new ConflictException("Transport postings need accounting review before cancellation"); };
  if (!invoice.bookings.length || invoice.bookings.length > 25 || journals.length > 50) return fail();
  const ids = new Set(invoice.bookings.map(row => row.id));
  if (journals.some(journal => !journal.sourceId || !ids.has(journal.sourceId) || journal.module !== "transport" || journal.status !== "POSTED" || !["SALE", "COST"].includes(journal.kind) || journal.branchId !== invoice.branchId || journal.reversedOfId || journal.date.toISOString() !== invoice.date.toISOString())) return fail();
  for (const booking of invoice.bookings) {
    const quotation = readTransportQuotation(booking);
    for (const kind of ["SALE", "COST"] as const) {
      const amount = money(kind === "SALE" ? booking.sellingPrice : booking.cost), rows = journals.filter(journal => journal.sourceId === booking.id && journal.kind === kind);
      if (rows.length !== (amount.isZero() ? 0 : 1)) return fail();
      if (amount.isZero()) continue;
      const lines = rows[0].lines;
      const debitCode = kind === "SALE" ? "1300" : "5100", creditCode = kind === "SALE" ? "4400" : "2100";
      const debit = lines.find(line => line.account.code === debitCode), credit = lines.find(line => line.account.code === creditCode);
      if (lines.length !== 2 || !debit || !credit || !debit.debit.equals(amount) || !debit.credit.isZero() || !credit.credit.equals(amount) || !credit.debit.isZero()) return fail();
      const expectedQuote = quotation ? journalForeignSide(kind === "SALE" ? quotation.selling : quotation.buying) : null;
      for (const line of lines) {
        let actualQuote;
        try { actualQuote = readForeignLinePricing(line.foreignPricing); } catch { return fail(); }
        if (JSON.stringify(actualQuote) !== JSON.stringify(expectedQuote)) return fail();
      }
      if (kind === "SALE") {
        if (debit.partyType !== "customer" || debit.partyId !== booking.customerId || credit.partyId || credit.partyType) return fail();
      } else if (credit.partyType !== "supplier" || credit.partyId !== booking.supplierId || debit.partyId || debit.partyType) return fail();
    }
  }
}

export async function readTransportCancellation(db: Pick<Prisma.TransactionClient, "auditLog" | "journalEntry" | "receipt" | "transportCancellationRecord">, invoice: Invoice): Promise<TransportCancellation | null> {
  const correction = await db.auditLog.findFirst({ where: { action: "CANCEL_PARTIAL_INVOICE", entity: "FinanceAction", entityId: `transport:${invoice.id}` }, select: { id: true } });
  if (correction) {
    const { data } = await readFinancialAction(db as Prisma.TransactionClient, correction.id);
    const ids = invoice.bookings.map(b => b.id).sort();
    if (data.evidence.kind !== "transport" || data.evidence.sourceId !== invoice.id || JSON.stringify(data.evidence.unitIds) !== JSON.stringify(ids) || data.branchId !== invoice.branchId || invoice.bookings.some(b => b.status.toUpperCase() !== "CANCELLED")) throw new ConflictException("Transport cancellation evidence requires review");
    return { reason: data.reason, cancelledAt: data.date, accountingDate: data.date };
  }
  if (db.transportCancellationRecord) { const paid = await readTransportRefundCancellation(db,invoice); if (paid) return paid; }
  const proof = await db.auditLog.findFirst({ where: { action: "CANCEL_TRANSPORT_INVOICE", entity: "TransportInvoice", entityId: invoice.id }, orderBy: { createdAt: "desc" }, select: { after: true } });
  const cancelled = invoice.bookings.filter(row => row.status.toUpperCase() === "CANCELLED");
  if (!proof && !cancelled.length) return null;
  const fail = () => { throw new ConflictException("Transport cancellation evidence needs accounting review"); };
  const after = proof?.after as Record<string, unknown> | null | undefined;
  if (invoice.bookings.some(row => !row.paid.isZero() || row.paymentStatus !== "UNPAID")) return fail();
  if (!after || after.version !== 1 || after.originalFingerprint !== invoice.fingerprint || !invoice.bookings.length || cancelled.length !== invoice.bookings.length || typeof after.reason !== "string" || !after.reason.trim() || after.reason.length > 1000 || typeof after.cancelledAt !== "string" || !Number.isFinite(Date.parse(after.cancelledAt)) || new Date(after.cancelledAt).toISOString() !== after.cancelledAt || !Array.isArray(after.bookingIds) || !Array.isArray(after.offsets) || after.offsets.length > 50) return fail();
  const expectedDate = new Date(Math.max(invoice.date.getTime(), Date.parse(after.cancelledAt))).toISOString();
  if (after.accountingDate !== undefined && after.accountingDate !== expectedDate) return fail();
  const accountingDate = typeof after.accountingDate === "string" ? after.accountingDate : after.cancelledAt;
  const bookingIds = invoice.bookings.map(row => row.id).sort();
  if (JSON.stringify([...after.bookingIds].sort()) !== JSON.stringify(bookingIds)) return fail();
  const offsets = after.offsets.map(value => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
    const row = value as Record<string, unknown>;
    if (typeof row.originalId !== "string" || typeof row.cancellationId !== "string") return fail();
    return { originalId: row.originalId, cancellationId: row.cancellationId };
  });
  const allIds = offsets.flatMap(row => [row.originalId, row.cancellationId]);
  if (new Set(allIds).size !== allIds.length) return fail();
  const journals = await db.journalEntry.findMany({ where: { module: "transport", sourceId: { in: bookingIds } }, include: { lines: { include: { account: true } } }, take: 101 });
  if (journals.length !== allIds.length || journals.some(row => !allIds.includes(row.id))) return fail();
  const originals: Journal[] = [];
  const shape = (journal: Journal, reverse: boolean) => journal.lines.map(line => {
    let quote;
    try { quote = readForeignLinePricing(line.foreignPricing); } catch { return fail(); }
    return JSON.stringify([line.accountId, (reverse ? line.credit : line.debit).toFixed(2), (reverse ? line.debit : line.credit).toFixed(2), line.partyType, line.partyId, quote]);
  }).sort();
  for (const pair of offsets) {
    const original = journals.find(row => row.id === pair.originalId), offset = journals.find(row => row.id === pair.cancellationId);
    if (!original || !offset || offset.kind !== "CANCELLATION" || offset.status !== "POSTED" || offset.sourceId !== original.sourceId || offset.branchId !== invoice.branchId || offset.date.toISOString() !== accountingDate || offset.reversedOfId || JSON.stringify(shape(original, true)) !== JSON.stringify(shape(offset, false))) return fail();
    originals.push(original);
  }
  validateTransportOriginals(invoice, originals);
  return { reason: after.reason, cancelledAt: after.cancelledAt, ...(after.accountingDate !== undefined ? { accountingDate } : {}) };
}
