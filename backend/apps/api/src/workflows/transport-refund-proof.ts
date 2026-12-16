import { readForeignTransportRefund } from "./foreign-transport-refund-proof";
import { ConflictException } from "@nestjs/common";
import { createHash } from "node:crypto";
import type { Prisma, TransportBooking, TransportInvoice } from "@prisma/client";
import { money } from "../finance/money";
import { validateTransportOriginals } from "./transport-cancellation-proof";

export type RefundInvoice = Pick<TransportInvoice, "id" | "branchId" | "fingerprint" | "date"> & { bookings: TransportBooking[] };
export type RefundJournal = Prisma.JournalEntryGetPayload<{ include: { lines: { include: { account: true } } } }>;
const fail = (): never => { throw new ConflictException("Transport refund evidence needs accounting review"); };
export const refundKinds = { SALE_OFFSET: "CANCELLATION", COST_OFFSET: "CANCELLATION", CUSTOMER_FEE: "CANCELLATION_FEE", SUPPLIER_FEE: "CANCELLATION_COST", REFUND: "CUSTOMER_REFUND" } as const;

/** Receipt rows have no status column: source totals, posted journals and explicit review are the evidence. */
export async function transportReceiptEvidence(db: Pick<Prisma.TransactionClient, "receipt" | "auditLog">, invoice: RefundInvoice, journals: RefundJournal[]) {
  const receipts = await db.receipt.findMany({ where: { transportBookingId: { in: invoice.bookings.map(row => row.id) } }, orderBy: { id: "asc" }, take: 101 });
  if (receipts.length > 100) fail();
  const reviews = receipts.length ? await db.auditLog.findMany({ where: { action: "REVIEW_RECEIPT", entity: "Receipt", entityId: { in: receipts.map(row => row.id) } }, select: { entityId: true } }) : [];
  const reviewed = new Set(reviews.map(row => row.entityId)), used = new Set<string>();
  for (const receipt of receipts) {
    const booking = invoice.bookings.find(row => row.id === receipt.transportBookingId);
    if (!booking || !reviewed.has(receipt.id) || receipt.customerId !== booking.customerId || receipt.branchId !== invoice.branchId || !receipt.amount.greaterThan(0) || !["CASH", "BANK"].includes(receipt.method) || !receipt.journalId || used.has(receipt.journalId) || [receipt.bookingId,receipt.ticketSaleId,receipt.hotelBookingId,receipt.starBookingId,receipt.serviceInvoiceId].some(Boolean)) fail();
    used.add(receipt.journalId!);
    const journal = journals.find(row => row.id === receipt.journalId);
    if (!journal || journal.kind !== "RECEIPT" || journal.status !== "POSTED" || journal.module !== "transport" || journal.sourceId !== booking!.id || journal.branchId !== invoice.branchId || journal.reversedOfId || journal.lines.length !== 2 || journal.lines.some(line => line.foreignPricing)) fail();
    const cash = journal!.lines.find(line => line.account.code === (receipt.method === "BANK" ? "1200" : "1100")), ar = journal!.lines.find(line => line.account.code === "1300");
    if (!cash || !ar || !cash.debit.equals(receipt.amount) || !cash.credit.isZero() || cash.partyType || cash.partyId || !ar.credit.equals(receipt.amount) || !ar.debit.isZero() || ar.partyType !== "customer" || ar.partyId !== booking!.customerId) fail();
  }
  for (const booking of invoice.bookings) {
    const paid = receipts.filter(row => row.transportBookingId === booking.id).reduce((sum,row) => sum.plus(row.amount), money(0));
    const status = paid.isZero() ? "UNPAID" : paid.equals(booking.sellingPrice) ? "PAID" : "PARTIAL";
    if (!paid.equals(booking.paid) || paid.greaterThan(booking.sellingPrice) || booking.paymentStatus !== status) fail();
  }
  return receipts;
}

const shape = (journal: RefundJournal, reverse = false) => journal.lines.map(line => JSON.stringify([line.accountId,(reverse ? line.credit : line.debit).toFixed(2),(reverse ? line.debit : line.credit).toFixed(2),line.partyType,line.partyId])).sort();

export async function readTransportRefundCancellation(db: Pick<Prisma.TransactionClient, "transportCancellationRecord" | "receipt" | "auditLog" | "journalEntry">, invoice: RefundInvoice) {
  const record = await db.transportCancellationRecord.findUnique({ where: { invoiceId: invoice.id }, include: { lines: { include: { journals: true }, orderBy: { bookingId: "asc" } } } });
  if (!record) return null;
  if (record.lines.some(row => row.foreignPricing != null)) return readForeignTransportRefund(db as Prisma.TransactionClient, invoice, record);
  const proof = await db.auditLog.findUnique({ where: { id: record.id } });
  const after = proof?.after as Record<string, unknown> | null;
  const requestHash = createHash("sha256").update(JSON.stringify({ invoiceId: invoice.id,reason: record.reason,method: record.method,lines: [...record.lines].sort((a,b) => a.bookingId.localeCompare(b.bookingId)).map(line => ({ bookingId: line.bookingId,paid: line.originalPaid.toFixed(2),cost: line.originalCost.toFixed(2),customerFee: line.customerFee.toFixed(2),supplierFee: line.supplierFee.toFixed(2) })) })).digest("hex");
  const issue = await db.auditLog.findUnique({ where: { id: invoice.id } });
  if (issue?.action !== "SUBMIT_TRANSPORT_INVOICE" || issue.entity !== "transportInvoice" || (issue.after as { fingerprint?: string } | null)?.fingerprint !== invoice.fingerprint || record.branchId !== invoice.branchId || record.originalFingerprint !== invoice.fingerprint || !["CASH", "BANK"].includes(record.method) || !record.reason.trim() || record.reason.length > 1000 || record.lines.length !== invoice.bookings.length || invoice.bookings.some(row => row.status.toUpperCase() !== "CANCELLED") || proof?.action !== "CANCEL_AND_REFUND_TRANSPORT" || proof.entity !== "TransportInvoice" || proof.entityId !== invoice.id || proof.userId !== record.createdById || after?.version !== 2 || after.requestHash !== record.requestHash || requestHash !== record.requestHash || after.cancellationId !== record.id || after.cancelledAt !== record.date.toISOString()) fail();
  const journals = await db.journalEntry.findMany({ where: { module: "transport", sourceId: { in: invoice.bookings.map(row => row.id) } }, include: { lines: { include: { account: true } } }, take: 301 });
  if (journals.length > 300 || journals.some(row => row.lines.some(line => line.foreignPricing))) fail();
  const originals = journals.filter(row => ["SALE","COST"].includes(row.kind)); validateTransportOriginals(invoice, originals);
  const receipts = await transportReceiptEvidence(db, invoice, journals);
  const linked = record.lines.flatMap(line => line.journals.map(row => row.journalId));
  const expected = [...originals.map(row => row.id),...receipts.map(row => row.journalId!),...linked];
  if (new Set(expected).size !== expected.length || journals.length !== expected.length || journals.some(row => !expected.includes(row.id))) fail();
  for (const line of record.lines) {
    const booking = invoice.bookings.find(row => row.id === line.bookingId);
    if (!booking || !booking.customerId || line.customerId !== booking.customerId || line.supplierId !== booking.supplierId || !line.originalSelling.equals(booking.sellingPrice) || !line.originalCost.equals(booking.cost) || !line.originalPaid.equals(booking.paid) || line.customerFee.isNegative() || line.customerFee.greaterThan(line.originalPaid) || line.supplierFee.isNegative() || line.supplierFee.greaterThan(line.originalCost) || !line.refundAmount.equals(line.originalPaid.minus(line.customerFee)) || JSON.stringify(line.receiptIds) !== JSON.stringify(receipts.filter(row => row.transportBookingId === line.bookingId).map(row => row.id).sort())) fail();
    const roles = [ ...(line.originalSelling.greaterThan(0) ? ["SALE_OFFSET"] : []), ...(line.originalCost.greaterThan(0) ? ["COST_OFFSET"] : []), ...(line.customerFee.greaterThan(0) ? ["CUSTOMER_FEE"] : []), ...(line.supplierFee.greaterThan(0) ? ["SUPPLIER_FEE"] : []), ...(line.refundAmount.greaterThan(0) ? ["REFUND"] : []) ];
    if (line.journals.length !== roles.length || new Set(line.journals.map(row => row.role)).size !== roles.length || line.journals.some(row => !roles.includes(row.role))) fail();
    for (const link of line.journals) {
      const journal = journals.find(row => row.id === link.journalId);
      if (!journal || journal.status !== "POSTED" || journal.branchId !== invoice.branchId || journal.sourceId !== line.bookingId || journal.date.toISOString() !== record.date.toISOString() || journal.reversedOfId || journal.kind !== refundKinds[link.role as keyof typeof refundKinds]) fail();
      if (link.role.endsWith("OFFSET")) {
        const original = originals.find(row => row.id === link.originalJournalId);
        if (!original || original.sourceId !== line.bookingId || original.kind !== (link.role === "SALE_OFFSET" ? "SALE" : "COST") || JSON.stringify(shape(original,true)) !== JSON.stringify(shape(journal!,false))) fail();
      } else {
        if (link.originalJournalId || journal!.lines.length !== 2) fail();
        const fee = link.role === "CUSTOMER_FEE" ? line.customerFee : link.role === "SUPPLIER_FEE" ? line.supplierFee : line.refundAmount;
        const debitCode = link.role === "SUPPLIER_FEE" ? "5100" : "1300", creditCode = link.role === "CUSTOMER_FEE" ? "4400" : link.role === "SUPPLIER_FEE" ? "2100" : record.method === "BANK" ? "1200" : "1100";
        const debit = journal!.lines.find(row => row.account.code === debitCode), credit = journal!.lines.find(row => row.account.code === creditCode);
        if (!debit || !credit || !debit.debit.equals(fee) || !debit.credit.isZero() || !credit.credit.equals(fee) || !credit.debit.isZero()) fail();
        if (link.role === "SUPPLIER_FEE") { if (debit!.partyType || debit!.partyId || credit!.partyType !== "supplier" || credit!.partyId !== line.supplierId) fail(); }
        else if (debit!.partyType !== "customer" || debit!.partyId !== line.customerId || credit!.partyType || credit!.partyId) fail();
      }
    }
  }
  return { reason: record.reason, cancelledAt: record.date.toISOString(), settlement: { method: record.method, lines: record.lines.map(line => ({ bookingId: line.bookingId, originalPaid: line.originalPaid.toFixed(2), customerFee: line.customerFee.toFixed(2), supplierFee: line.supplierFee.toFixed(2), refundAmount: line.refundAmount.toFixed(2) })) } };
}
