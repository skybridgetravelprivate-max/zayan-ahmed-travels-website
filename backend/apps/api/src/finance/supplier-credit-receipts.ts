import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import type { AuthUser } from "../auth/auth.types";
import type { AccountingService } from "./accounting.service";
import type { AuditService } from "../common/audit.service";
import { foreignSettlementDay, foreignSettlementReference } from "./foreign-settlement-input";
import { readForeignLinePricing, foreignLinePricing } from "../../../../packages/config/foreign-pricing.cjs";
import { foreignPartialAllocationPricing, readForeignPartialAllocationPricing } from "../../../../packages/config/foreign-partial-allocation.cjs";
import { foreignPartialJournal } from "./foreign-partial-receipts";
import { assertBaseCurrency } from "./base-currency";
import { actionId, actionJournal, financialAuthority, financialDigest, financialObject, readFinancialAction, financialActionDisplay, type FinancialAction } from "./financial-action-proof";

const refresh = () => new ConflictException("Refresh the supplier credit and remaining recoverable balance");
type CreditLine = Prisma.JournalLineGetPayload<{ include: { journal: true; account: true } }>;
export class SupplierCreditReceipts {
  constructor(private db: PrismaService, private accounting: AccountingService, private audit: AuditService) {}
  private quote(line: CreditLine) {
    if (line.account.code !== "2100" || line.account.type !== "LIABILITY" || line.partyType !== "supplier" || !line.partyId || !line.journal.branchId || line.journal.status !== "POSTED" || !line.credit.isZero() || !line.debit.gt(0)) throw refresh();
    const quote = line.foreignPricing == null ? foreignLinePricing({ currency: "PKR", amount: line.debit.toFixed(2), roe: "1", action: "MULTIPLY" }) : readForeignLinePricing(line.foreignPricing);
    if (!quote || quote.baseAmount !== line.debit.toFixed(2)) throw refresh();
    return quote;
  }
  private async credit(tx: Prisma.TransactionClient, supplierId: string, branchId: string) {
    const rows = await tx.journalLine.findMany({ where: { partyType: "supplier", partyId: supplierId, account: { code: "2100" }, journal: { branchId, status: { in: ["POSTED", "REVERSED"] } } }, include: { journal: true, account: true }, take: 50001 });
    if (rows.length > 50000) throw new BadRequestException("Supplier credit history exceeds the review limit");
    let booked = new Prisma.Decimal(0);
    const native = new Map<string, Prisma.Decimal>();
    for (const line of rows) {
      booked = booked.plus(line.debit).minus(line.credit);
      const q = line.foreignPricing == null ? null : readForeignLinePricing(line.foreignPricing);
      if (line.foreignPricing != null && (!q || q.baseAmount !== line.debit.plus(line.credit).toFixed(2))) throw refresh();
      const currency = q?.currency ?? "PKR", value = new Prisma.Decimal(q?.amount ?? line.debit.plus(line.credit));
      native.set(currency, (native.get(currency) ?? new Prisma.Decimal(0)).plus(line.debit.gt(0) ? value : value.negated()));
    }
    return { rows, booked, native };
  }
  private async party(tx: Prisma.TransactionClient, supplierId: string, branchId: string) {
    await tx.$queryRaw`SELECT id FROM "Branch" WHERE id=${branchId} FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "Supplier" WHERE id=${supplierId} FOR UPDATE`;
    const supplier = await tx.supplier.findUnique({ where: { id: supplierId } }), branch = await tx.branch.findUnique({ where: { id: branchId } });
    if (!supplier || supplier.deletedAt || supplier.status !== "ACTIVE" || !branch || branch.status !== "ACTIVE") throw new NotFoundException("Supplier or branch unavailable");
    await assertBaseCurrency(tx, { currency: "PKR" });
    return supplier;
  }
  private async chain(tx: Prisma.TransactionClient, line: CreditLine) {
    const records = await tx.auditLog.findMany({ where: { entity: "FinanceAction", entityId: line.id, action: "SUPPLIER_CREDIT_RECEIPT" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1001 });
    if (records.length > 1000) throw refresh();
    let lastId: string | null = null, pricing: ReturnType<typeof readForeignPartialAllocationPricing> | undefined;
    // Previous IDs, rather than timestamps, define the immutable cumulative allocation order.
    const pending = new Map(records.map(r => [r.id, r]));
    while (pending.size) {
      const next = [...pending.values()].filter(r => (r.after as unknown as FinancialAction).evidence?.previousId === lastId);
      if (next.length !== 1) throw refresh();
      const current = next[0], saved = await readFinancialAction(tx, current.id), evidence = saved.data.evidence;
      const p = readForeignPartialAllocationPricing(evidence.calculation);
      if (evidence.lineId !== line.id || evidence.supplierId !== line.partyId || saved.data.branchId !== line.journal.branchId || financialDigest(p.quotation) !== financialDigest(this.quote(line)) || p.before.amount !== (pricing?.allocatedNativeAmount ?? "0.00") || p.before.baseAmount !== (pricing?.allocatedBookedPKR ?? "0.00")) throw refresh();
      lastId = current.id; pricing = p; pending.delete(current.id);
    }
    return { lastId, pricing };
  }
  async candidates(user: AuthUser, query: { supplierId?: string; branchId?: string; currency?: string }) {
    financialAuthority(user);
    const supplierId = foreignSettlementReference(query.supplierId), branchId = foreignSettlementReference(query.branchId);
    return this.db.$transaction(async tx => {
      const supplier = await this.party(tx, supplierId, branchId), credit = await this.credit(tx, supplierId, branchId), rows = [];
      for (const line of credit.rows.filter(l => l.journal.status === "POSTED" && l.journal.module !== "supplier-credit-receipt" && l.debit.gt(0) && l.credit.isZero())) {
        if (rows.length === 250) break;
        const q = this.quote(line);
        if (query.currency && q.currency !== query.currency) continue;
        const prior = await this.chain(tx, line), native = new Prisma.Decimal(q.amount).minus(prior.pricing?.allocatedNativeAmount ?? 0), booked = new Prisma.Decimal(q.baseAmount).minus(prior.pricing?.allocatedBookedPKR ?? 0), available = credit.native.get(q.currency) ?? new Prisma.Decimal(0);
        if (native.lte(0) || available.lte(0) || credit.booked.lt(0)) continue;
        const evidence = { lineId: line.id, supplierId, branchId, quote: q, previousId: prior.lastId, previous: prior.pricing ?? null, availableNative: available.toFixed(2), availableBookedPKR: credit.booked.toFixed(2) };
        const latest = credit.rows.reduce((d, row) => row.journal.date > d ? row.journal.date : d, line.journal.date);
        rows.push({ lineId: line.id, reference: line.journal.entryNumber, currency: q.currency, quotation: q, remainingNativeAmount: native.toFixed(2), remainingBookedPKR: booked.toFixed(2), availableNativeAmount: available.toFixed(2), availableBookedPKR: credit.booked.toFixed(2), earliestDate: latest.toISOString(), reviewToken: financialDigest(evidence) });
      }
      return { supplier: supplier.name, supplierId, branchId, rows };
    }, { maxWait: 10000, timeout: 60000 });
  }
  async details(user: AuthUser, id: string) {
    financialAuthority(user);
    return this.db.$transaction(async tx => { const { data } = await readFinancialAction(tx, foreignSettlementReference(id)); if (data.action !== "SUPPLIER_CREDIT_RECEIPT") throw refresh(); return financialActionDisplay(id, data); });
  }
  async submission(user: AuthUser, key: unknown) { return this.details(user, actionId(user, "supplier-credit-receipt", key)); }
  async post(user: AuthUser, raw: unknown, key: unknown) {
    financialAuthority(user, true);
    const r = financialObject(raw, ["supplierId", "branchId", "lineId", "reviewToken", "nativeAmount", "roe", "method", "fxAccountId", "date", "reason", "reviewed"]);
    if (r.reviewed !== true || !["CASH", "BANK"].includes(String(r.method)) || typeof r.reason !== "string" || !r.reason.trim() || r.reason.length > 1000 || r.reason.includes("\0") || typeof r.nativeAmount !== "string" || typeof r.roe !== "string") throw new BadRequestException("Review the money actually received, supplier credit and date");
    const input = { supplierId: foreignSettlementReference(r.supplierId), branchId: foreignSettlementReference(r.branchId), lineId: foreignSettlementReference(r.lineId), reviewToken: String(r.reviewToken), nativeAmount: r.nativeAmount, roe: r.roe, method: String(r.method), fxAccountId: r.fxAccountId ? foreignSettlementReference(r.fxAccountId) : null, date: foreignSettlementDay(r.date), reason: r.reason.trim() };
    const id = actionId(user, "supplier-credit-receipt", key), requestHash = financialDigest(input);
    let replay = false;
    try { await this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 43))::text`;
      const supplier = await this.party(tx, input.supplierId, input.branchId);
      const previous = await tx.auditLog.findUnique({ where: { id } });
      if (previous) { replay = true; const saved = await readFinancialAction(tx, id); if (saved.record.userId !== user.id || saved.data.requestHash !== requestHash) throw refresh(); return; }
      const line = await tx.journalLine.findUnique({ where: { id: input.lineId }, include: { journal: true, account: true } });
      if (!line || line.partyId !== input.supplierId || line.journal.branchId !== input.branchId) throw refresh();
      await tx.$queryRaw`SELECT id FROM "JournalEntry" WHERE id=${line.journalId} FOR SHARE`;
      if ((await tx.journalEntry.findUnique({ where: { id: line.journalId } }))?.status !== "POSTED") throw refresh();
      const q = this.quote(line), prior = await this.chain(tx, line), credit = await this.credit(tx, input.supplierId, input.branchId), available = credit.native.get(q.currency) ?? new Prisma.Decimal(0);
      const evidence = { lineId: line.id, supplierId: input.supplierId, branchId: input.branchId, quote: q, previousId: prior.lastId, previous: prior.pricing ?? null, availableNative: available.toFixed(2), availableBookedPKR: credit.booked.toFixed(2) };
      if (input.reviewToken !== financialDigest(evidence) || (q.currency === "PKR" && input.roe !== "1")) throw refresh();
      let p: ReturnType<typeof foreignPartialAllocationPricing>;
      try { p = foreignPartialAllocationPricing({ direction: "RECEIPT", quotation: q, allocatedNativeAmount: prior.pricing?.allocatedNativeAmount ?? "0.00", allocatedBookedPKR: prior.pricing?.allocatedBookedPKR ?? "0.00", nativeAmount: input.nativeAmount, roe: input.roe }); } catch { throw new BadRequestException("Invalid supplier return amount or agreed rate"); }
      if (new Prisma.Decimal(p.nativeAmount).gt(available) || new Prisma.Decimal(p.bookedPKR).gt(credit.booked)) throw new BadRequestException("Supplier return exceeds the verified debit balance");
      const latest = credit.rows.reduce((d, row) => row.journal.date > d ? row.journal.date : d, line.journal.date);
      if (input.date < latest.toISOString().slice(0,10)) throw new BadRequestException("Supplier return cannot precede its credit history");
      const date = new Date(Math.max(Date.parse(input.date + "T00:00:00Z"), latest.getTime()));
      const cash = await this.accounting.accountByCode(input.method === "BANK" ? "1200" : "1100", tx), fx = input.fxAccountId ? await tx.chartOfAccount.findUnique({ where: { id: input.fxAccountId } }) : null;
      const different = p.gainPKR !== "0.00" || p.lossPKR !== "0.00";
      if (cash.type !== "ASSET" || (different ? !fx || fx.type !== (p.gainPKR !== "0.00" ? "REVENUE" : "EXPENSE") : !!input.fxAccountId)) throw new BadRequestException("Select the required cash and exchange difference ledgers");
      const lines = foreignPartialJournal(p, line.accountId, input.supplierId, cash.id, input.fxAccountId).map(l => l.partyType ? { ...l, partyType: "supplier" } : l);
      const journal = await this.accounting.postJournal({ db: tx, userId: user.id, branchId: input.branchId, date, kind: "SUPPLIER_REFUND", module: "supplier-credit-receipt", sourceId: id, memo: `Supplier money received: ${supplier.name}`, lines });
      const proof = { version: 1 as const, action: "SUPPLIER_CREDIT_RECEIPT" as const, requestHash, branchId: input.branchId, date: date.toISOString(), reference: journal.entryNumber, amountPKR: p.actualPKR, reason: input.reason, method: input.method, journals: [actionJournal(journal)], evidence: { supplierId: input.supplierId, lineId: line.id, previousId: prior.lastId, calculation: p } };
      await this.audit.log({ db: tx, id, userId: user.id, action: proof.action, entity: "FinanceAction", entityId: line.id, after: { ...proof, fingerprint: financialDigest(proof) } });
    }, { maxWait: 10000, timeout: 60000 }); } catch (e) { if (!replay && (e instanceof ConflictException || e instanceof NotFoundException)) throw new ConflictException({ code: "FINANCIAL_ACTION_NOT_POSTED", message: "The review changed and this request was not posted. Refresh the original evidence." }); throw e; }
    return this.details(user, id);
  }
}
