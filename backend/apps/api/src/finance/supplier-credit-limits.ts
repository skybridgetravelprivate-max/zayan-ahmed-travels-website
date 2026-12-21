import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { readForeignLinePricing } from "../../../../packages/config/foreign-pricing.cjs";
import { readFinancialAction } from "./financial-action-proof";
const fail = () => new ConflictException("Review supplier credits and unassigned payments before another native payment");

/** Only proved cancellations/returns may supplement the pre-existing native-payment debit history. */
export async function reviewSupplierDebitHistory(tx: Prisma.TransactionClient, supplierId: string, branchId: string) {
  const rows = await tx.journalLine.findMany({ where: { partyType: "supplier", partyId: supplierId, account: { code: "2100" }, debit: { gt: 0 }, journal: { branchId, status: { in: ["POSTED", "REVERSED"] }, NOT: { module: { in: ["supplier-foreign-settlement", "supplier-foreign-partial"] } } } }, include: { journal: true }, take: 1001 });
  if (rows.length > 1000) throw fail();
  if (!rows.length) return;
  const proofs = await tx.auditLog.findMany({ where: { entity: "FinanceAction", action: { in: ["CANCEL_PARTIAL_INVOICE", "SUPPLIER_CREDIT_RECEIPT"] }, after: { path: ["branchId"], equals: branchId } }, select: { id: true } });
  const journals = new Set<string>();
  for (const record of proofs) { const saved = await readFinancialAction(tx, record.id); saved.data.journals.forEach(j => journals.add(j.id)); }
  for (const row of rows) {
    if (journals.has(row.journalId)) continue;
    if (row.journal.kind === "CANCELLATION") {
      const refund = await tx.invoiceForeignRefundJournal.findUnique({ where: { journalId: row.journalId } });
      if (refund?.role === "COST_OFFSET") { const { readInvoiceForeignRefund } = await import("../workflows/foreign-invoice-refunds"); await readInvoiceForeignRefund(tx, refund.refundId); continue; }
    }
    throw fail();
  }
}

/** Net party balances stop a new invoice payment from ignoring an existing cancellation credit. */
export async function assertSupplierCreditLimit(tx: Prisma.TransactionClient, supplierId: string, branchId: string, currency: string, nativeAmount: string, bookedPKR: string) {
  const lines = await tx.journalLine.findMany({ where: { partyType: "supplier", partyId: supplierId, account: { code: "2100" }, journal: { branchId, status: { in: ["POSTED", "REVERSED"] } } }, select: { debit: true, credit: true, foreignPricing: true }, take: 50001 });
  if (lines.length > 50000) throw fail();
  let native = new Prisma.Decimal(0), booked = new Prisma.Decimal(0);
  for (const line of lines) {
    booked = booked.plus(line.credit).minus(line.debit);
    const quote = readForeignLinePricing(line.foreignPricing);
    if (line.foreignPricing != null && (!quote || quote.baseAmount !== line.debit.plus(line.credit).toFixed(2))) throw fail();
    if (quote?.currency === currency) native = native.plus(line.credit.gt(0) ? quote.amount : new Prisma.Decimal(quote.amount).negated());
  }
  if (new Prisma.Decimal(nativeAmount).gt(native) || new Prisma.Decimal(bookedPKR).gt(booked)) throw fail();
}
