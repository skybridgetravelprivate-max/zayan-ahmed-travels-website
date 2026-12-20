import { ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import { money } from "./money";
import { foreignOriginalInclude, foreignSourceIdentity } from "./foreign-settlement-sources";
import { foreignSettlementPricing } from "../../../../packages/config/foreign-settlement-pricing.cjs";
import { readForeignLinePricing } from "../../../../packages/config/foreign-pricing.cjs";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { AccountingService } from "./accounting.service";

type Db = Prisma.TransactionClient | PrismaService;
const fail = (): never => { throw new ConflictException("Recorded foreign settlement evidence requires review; do not post again"); };
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
const shape = (rows: { accountId: string; debit: Prisma.Decimal; credit: Prisma.Decimal; partyType?: string | null; partyId?: string | null; foreignPricing?: unknown }[]) => rows.map(row => canonical({ accountId: row.accountId, debit: row.debit.toFixed(2), credit: row.credit.toFixed(2), partyType: row.partyType || null, partyId: row.partyId || null, quotation: readForeignLinePricing(row.foreignPricing) })).sort();

export async function readForeignSettlement(db: Db, id: string) {
  const row = await db.foreignSettlement.findUnique({ where: { id }, include: { customer: { select: { fullName: true } }, gainAccount: { select: { code: true, name: true } }, lossAccount: { select: { code: true, name: true } }, allocations: { include: { receipt: true, originalJournalLine: { include: foreignOriginalInclude } } } } });
  if (!row) throw new NotFoundException("Foreign settlement is not confirmed");
  try {
    if (!row.allocations.length || row.allocations.length > 100) return fail();
    const snapshot = row.pricing as { version?: number; calculation?: unknown; sources?: { lineId: string; source: string; sourceId: string; reference: string }[] };
    if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.sources) || snapshot.sources.length !== row.allocations.length || new Set(snapshot.sources.map(source => source.lineId)).size !== row.allocations.length) return fail();
    const calculation = foreignSettlementPricing({ currency: row.currency, roe: row.roe, lines: row.allocations.map(allocation => ({ lineId: allocation.originalJournalLineId, quotation: allocation.originalQuotation })) });
    if (canonical(snapshot.calculation) !== canonical(calculation) || calculation.nativeAmount !== row.nativeAmount.toFixed(2) || calculation.bookedPKR !== row.bookedPKR.toFixed(2) || calculation.receivedPKR !== row.receivedPKR.toFixed(2) || calculation.gainPKR !== row.gainPKR.toFixed(2) || calculation.lossPKR !== row.lossPKR.toFixed(2)) return fail();
    const evidence = await db.auditLog.findFirst({ where: { action: "POST_FOREIGN_SETTLEMENT", entity: "ForeignSettlement", entityId: row.id, userId: row.createdById, after: { path: ["fingerprint"], equals: row.fingerprint } }, select: { id: true } });
    if (!evidence) return fail();
    const receiptIds = [...new Set(row.allocations.map(allocation => allocation.receiptId))];
    if (receiptIds.length > 25) return fail();
    const reviews = await db.auditLog.findMany({ where: { action: "REVIEW_RECEIPT", entity: "Receipt", entityId: { in: receiptIds } }, select: { entityId: true } });
    if (new Set(reviews.map(review => review.entityId)).size !== receiptIds.length) return fail();
    const ids = [...receiptIds.map(id => row.allocations.find(allocation => allocation.receiptId === id)!.receipt.journalId), ...(row.fxJournalId ? [row.fxJournalId] : [])];
    if (ids.some(id => !id) || new Set(ids).size !== ids.length) return fail();
    const journals = await db.journalEntry.findMany({ where: { id: { in: ids as string[] } }, include: { lines: true } });
    if (journals.length !== ids.length) return fail();
    for (const allocation of row.allocations) {
      const line = allocation.originalJournalLine, receipt = allocation.receipt, source = foreignSourceIdentity(line);
      const projected = snapshot.sources.find(value => value.lineId === line.id), calculated = calculation.allocations.find(value => value.lineId === line.id);
      const originalQuote = readForeignLinePricing(line.foreignPricing);
      if (!originalQuote || !projected || !calculated || projected.source !== source.field || projected.sourceId !== source.id || typeof projected.reference !== "string" || !projected.reference || projected.reference.length > 200 || calculated.bookedPKR !== allocation.bookedPKR.toFixed(2) || calculated.nativeAmount !== allocation.nativeAmount.toFixed(2) || calculated.receivedPKR !== allocation.receivedPKR.toFixed(2) || canonical(originalQuote) !== canonical(readForeignLinePricing(allocation.originalQuotation))) return fail();
      if (line.foreignSettlementAllocation?.id !== allocation.id || line.account.code !== "1300" || line.journal.kind !== "SALE" || line.journal.status !== "POSTED" || line.journal.branchId !== row.branchId || line.journal.date > row.date || line.partyType !== "customer" || line.partyId !== row.customerId || !line.credit.isZero() || !line.debit.equals(allocation.bookedPKR)) return fail();
      const group = row.allocations.filter(value => value.receiptId === receipt.id);
      const booked = group.reduce((sum, value) => sum.plus(value.bookedPKR), new Prisma.Decimal(0));
      if (receipt[source.field] !== source.id || receipt.customerId !== row.customerId || receipt.branchId !== row.branchId || receipt.method !== row.method || receipt.date.getTime() !== row.date.getTime() || !receipt.amount.equals(booked)) return fail();
      const journal = journals.find(value => value.id === receipt.journalId);
      if (!journal || journal.kind !== "RECEIPT" || journal.status !== "POSTED" || journal.sourceId !== source.id || journal.branchId !== row.branchId || journal.date.getTime() !== row.date.getTime()) return fail();
      const anticipated = group.flatMap(value => [{ accountId: row.cashAccountId, debit: value.bookedPKR, credit: new Prisma.Decimal(0), foreignPricing: value.originalQuotation }, { accountId: value.originalJournalLine.accountId, debit: new Prisma.Decimal(0), credit: value.bookedPKR, partyType: "customer", partyId: row.customerId, foreignPricing: value.originalQuotation }]);
      if (canonical(shape(journal.lines)) !== canonical(shape(anticipated))) return fail();
    }
    const fx = journals.find(journal => journal.id === row.fxJournalId), delta = row.gainPKR.plus(row.lossPKR);
    if (delta.greaterThan(0)) {
      if (!fx || fx.kind !== "FX_SETTLEMENT" || fx.module !== "foreign-settlement" || fx.sourceId !== row.id || fx.status !== "POSTED" || fx.branchId !== row.branchId || fx.date.getTime() !== row.date.getTime()) return fail();
      const gain = row.gainPKR.greaterThan(0), accountId = gain ? row.gainAccountId : row.lossAccountId;
      if (!accountId || (gain ? row.lossAccountId : row.gainAccountId)) return fail();
      const expected = gain ? [{ accountId: row.cashAccountId, debit: delta, credit: new Prisma.Decimal(0) }, { accountId, debit: new Prisma.Decimal(0), credit: delta }] : [{ accountId, debit: delta, credit: new Prisma.Decimal(0) }, { accountId: row.cashAccountId, debit: new Prisma.Decimal(0), credit: delta }];
      if (canonical(shape(fx.lines)) !== canonical(shape(expected))) return fail();
    } else if (row.fxJournalId || row.gainAccountId || row.lossAccountId) return fail();
    return { id: row.id, settlementNumber: row.settlementNumber, date: row.date.toISOString(), customer: row.customer.fullName, currency: row.currency, roe: row.roe, nativeAmount: calculation.nativeAmount, bookedPKR: calculation.bookedPKR, receivedPKR: calculation.receivedPKR, gainPKR: calculation.gainPKR, lossPKR: calculation.lossPKR, fxAccount: row.gainAccount || row.lossAccount || null, method: row.method, receivedCurrency: "PKR", allocations: receiptIds.map(receiptId => {
      const group = row.allocations.filter(value => value.receiptId === receiptId), allocation = group[0];
      const source = snapshot.sources!.find(value => value.lineId === allocation.originalJournalLineId)!;
      const total = (field: "nativeAmount" | "bookedPKR" | "receivedPKR") => group.reduce((sum, value) => sum.plus(value[field]), new Prisma.Decimal(0)).toFixed(2);
      return { receiptId, receiptNo: allocation.receipt.receiptNo, source: source.source, reference: source.reference, nativeAmount: total("nativeAmount"), bookedPKR: total("bookedPKR"), receivedPKR: total("receivedPKR") };
    }) };
  } catch (error) { if (error instanceof ConflictException) throw error; return fail(); }
}

/** Called only after the receipt's normal owner/scope authorization; returns no historical book rate or gain/loss. */
export async function foreignReceiptProjection(db: PrismaService, receiptId: string) {
  return db.$transaction(async tx => {
    const allocations = await tx.foreignSettlementAllocation.findMany({ where: { receiptId }, select: { settlementId: true }, distinct: ["settlementId"] });
    const partial = await tx.foreignPartialReceipt.findUnique({ where: { receiptId }, select: { id: true } });
    if (partial) {
      if (allocations.length) return fail();
      const { ForeignPartialReceipts } = await import("./foreign-partial-receipts");
      const seq = new SequenceService(db), audit = new AuditService(db);
      const receipt = await new ForeignPartialReceipts(db, seq, audit, new AccountingService(db, seq, audit)).readInTransaction(tx, partial.id);
      return { settlementNumber: receipt.settlementNumber, currency: receipt.currency, roe: receipt.calculation.cashQuotation.roe, nativeAmount: receipt.nativeAmount, receivedPKR: receipt.receivedPKR, reference: receipt.reference };
    }
    if (!allocations.length) return null;
    if (allocations.length !== 1) return fail();
    const settlement = await readForeignSettlement(tx, allocations[0].settlementId), receipt = settlement.allocations.find(row => row.receiptId === receiptId);
    if (!receipt) return fail();
    return { settlementNumber: settlement.settlementNumber, currency: settlement.currency, roe: settlement.roe, nativeAmount: receipt.nativeAmount, receivedPKR: money(receipt.receivedPKR).toFixed(2), reference: receipt.reference };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
