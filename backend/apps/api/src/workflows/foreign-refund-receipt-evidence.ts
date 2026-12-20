import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ForeignPartialReceipts } from "../finance/foreign-partial-receipts";
import { readForeignSettlement } from "../finance/foreign-settlement-proof";
import { AccountingService } from "../finance/accounting.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import type { ForeignOriginalLine } from "../finance/foreign-settlement-sources";
import { readForeignLinePricing } from "../../../../packages/config/foreign-pricing.cjs";

/** Reads actual immutable receipts. It never creates a legacy full allocation for installments. */
export async function foreignRefundReceiptEvidence(tx: Prisma.TransactionClient, line: Pick<ForeignOriginalLine, "id" | "foreignPricing">, field: "bookingId" | "ticketSaleId" | "hotelBookingId" | "serviceInvoiceId" | "transportBookingId", sourceId: string, verifiedSettlements = new Set<string>()) {
  const fail = (): never => { throw new ConflictException("Refund requires complete verified native receipt evidence"); };
  const q = readForeignLinePricing(line.foreignPricing); if (!q) return fail();
  const full = await tx.foreignSettlementAllocation.findUnique({ where: { originalJournalLineId: line.id }, include: { receipt: true } });
  const partials = await tx.foreignPartialReceipt.findMany({ where: { originalJournalLineId: line.id }, include: { receipt: true }, orderBy: { position: "asc" }, take: 1001 });
  if (full) {
    if (partials.length || full.receipt[field] !== sourceId) return fail();
    if (!verifiedSettlements.has(full.settlementId)) {
      await readForeignSettlement(tx, full.settlementId);
      verifiedSettlements.add(full.settlementId);
    }
    return { allocationId: full.id, fullAllocationId: full.id, partialReceiptId: null, receiptIds: [full.receiptId], receiptDate: full.receipt.date.toISOString(), receipt: { currency: q.currency, nativeAmount: full.nativeAmount.toFixed(2), bookedPKR: full.bookedPKR.toFixed(2), actualPKR: full.receivedPKR.toFixed(2) } };
  }
  if (!partials.length || partials.length > 1000 || partials.some(p => p.receipt[field] !== sourceId)) return fail();
  const last = partials.at(-1)!;
  const seq = new SequenceService(tx as never), audit = new AuditService(tx as never), accounting = new AccountingService(tx as never, seq, audit);
  const checked = await new ForeignPartialReceipts(tx as never, seq, audit, accounting).readInTransaction(tx, last.id);
  if (!checked.complete || checked.calculation.allocatedNativeAmount !== q.amount || checked.calculation.allocatedBookedPKR !== q.baseAmount) return fail();
  const actual = partials.reduce((sum, p) => sum.plus(p.receivedPKR), new Prisma.Decimal(0));
  return { allocationId: last.id, fullAllocationId: null, partialReceiptId: last.id, partialReceiptIds: partials.map(p => p.id), receiptIds: partials.map(p => p.receiptId), receiptDate: last.date.toISOString(), receipt: { currency: q.currency, nativeAmount: q.amount, bookedPKR: q.baseAmount, actualPKR: actual.toFixed(2) } };
}
