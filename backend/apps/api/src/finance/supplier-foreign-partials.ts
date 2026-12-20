import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import type { SequenceService } from "../common/sequence.service";
import type { AuditService } from "../common/audit.service";
import type { AuthUser } from "../auth/auth.types";
import { submissionId } from "../common/submission-id";
import { AccountingService, GL, type JournalLineInput } from "./accounting.service";
import { assertBaseCurrency } from "./base-currency";
import { foreignSettlementAuthority, foreignSettlementDay, foreignSettlementReference } from "./foreign-settlement-input";
import { foreignOriginalInclude, lockForeignSettlementSources, type ForeignOriginalLine } from "./foreign-settlement-sources";
import { supplierForeignSource, canonical, journalShape } from "./supplier-foreign-source";
import { readForeignLinePricing, quotationCurrencies } from "../../../../packages/config/foreign-pricing.cjs";
import { foreignPartialAllocationPricing, readForeignPartialAllocationPricing, type ForeignPartialAllocationPricing } from "../../../../packages/config/foreign-partial-allocation.cjs";

const digest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
const conflict = () => new ConflictException("Refresh and review the original payable and its remaining native balance");
const identity = (user: AuthUser, key: unknown) => "sfp_" + submissionId("supplier-foreign-partial", [user.id], key).split(":")[1];
const include = { payment: true, journal: { include: { lines: true } } } as const;

export function supplierPartialInput(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequestException("Review a partial supplier payment");
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).some(k => !["supplierId", "branchId", "lineId", "reviewToken", "date", "nativeAmount", "roe", "method", "fxAccountId", "reviewed"].includes(k)) || r.reviewed !== true || !["CASH", "BANK"].includes(String(r.method)) || typeof r.reviewToken !== "string" || !/^[a-f0-9]{64}$/.test(r.reviewToken) || typeof r.nativeAmount !== "string" || !/^\d{1,16}(?:\.\d{1,2})?$/.test(r.nativeAmount) || typeof r.roe !== "string" || !/^\d{1,9}(?:\.\d{1,8})?$/.test(r.roe)) throw new BadRequestException("Review an exact native amount, agreed rate, date and CASH/BANK method");
  return { supplierId: foreignSettlementReference(r.supplierId), branchId: foreignSettlementReference(r.branchId), lineId: foreignSettlementReference(r.lineId), reviewToken: r.reviewToken, date: foreignSettlementDay(r.date), nativeAmount: r.nativeAmount, roe: r.roe, method: r.method as "CASH" | "BANK", fxAccountId: r.fxAccountId === undefined ? null : foreignSettlementReference(r.fxAccountId), reviewed: true };
}

export function supplierPartialJournal(p: ForeignPartialAllocationPricing, ap: string, supplierId: string, cash: string, difference: string | null): JournalLineInput[] {
  if (p.direction !== "PAYMENT" || p.after.baseAmount === "0.00" || (p.before.amount !== "0.00" && p.before.baseAmount === "0.00")) throw new BadRequestException("The cumulative original payable must convert to at least one PKR cent");
  const lines: JournalLineInput[] = [{ accountId: ap, debit: p.after.baseAmount, credit: "0", partyType: "supplier", partyId: supplierId, foreignPricing: p.after }];
  if (p.before.amount !== "0.00") lines.push({ accountId: ap, debit: "0", credit: p.before.baseAmount, partyType: "supplier", partyId: supplierId, foreignPricing: p.before });
  lines.push({ accountId: cash, debit: "0", credit: p.actualPKR });
  if (p.gainPKR !== "0.00") lines.push({ accountId: difference!, debit: "0", credit: p.gainPKR });
  if (p.lossPKR !== "0.00") lines.push({ accountId: difference!, debit: p.lossPKR, credit: "0" });
  return lines;
}

export class SupplierForeignPartials {
  constructor(private db: PrismaService, private seq: SequenceService, private audit: AuditService, private accounting: AccountingService) {}
  private authority(user: AuthUser, write = false) {
    foreignSettlementAuthority(user);
    if (write && process.env.BUSINESS_WRITES_DISABLED && process.env.BUSINESS_WRITES_DISABLED !== "false") throw new ServiceUnavailableException("Business writes are temporarily disabled");
  }
  private async party(tx: Prisma.TransactionClient, supplierId: string, branchId: string) {
    await tx.$queryRaw`SELECT id FROM "Branch" WHERE id=${branchId} FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "Supplier" WHERE id=${supplierId} FOR SHARE`;
    const supplier = await tx.supplier.findUnique({ where: { id: supplierId } }), branch = await tx.branch.findUnique({ where: { id: branchId } });
    if (!supplier || supplier.deletedAt || supplier.status !== "ACTIVE" || !branch || branch.status !== "ACTIVE") throw new NotFoundException("Supplier or branch unavailable");
    if (await tx.journalLine.findFirst({ where: { partyType: "supplier", partyId: supplierId, debit: { gt: 0 }, account: { code: GL.AP }, journal: { branchId, status: { in: ["POSTED", "REVERSED"] }, NOT: { module: { in: ["supplier-foreign-settlement", "supplier-foreign-partial"] } } } }, select: { id: true } })) throw conflict();
    return { supplier: supplier.name, branch: branch.name };
  }
  private quotation(line: ForeignOriginalLine, supplierId: string, branchId: string) {
    const q = readForeignLinePricing(line.foreignPricing);
    if (!q || q.currency === "PKR" || q.amount === "0.00" || q.baseAmount === "0.00" || line.account.code !== GL.AP || line.account.type !== "LIABILITY" || line.partyType !== "supplier" || line.partyId !== supplierId || line.journal.branchId !== branchId || line.journal.kind !== "COST" || line.journal.status !== "POSTED" || !line.debit.isZero() || line.credit.toFixed(2) !== q.baseAmount) throw conflict();
    return q;
  }
  private async chain(tx: Prisma.TransactionClient, line: ForeignOriginalLine) {
    if (await tx.supplierForeignAllocation.findUnique({ where: { originalJournalLineId: line.id } })) throw conflict();
    const rows = await tx.supplierForeignPartialPayment.findMany({ where: { originalJournalLineId: line.id }, include, orderBy: { position: "asc" }, take: 1001 });
    if (rows.length > 1000) throw conflict();
    const audits = await tx.auditLog.findMany({ where: { entity: "SupplierForeignPartialPayment", action: "POST_SUPPLIER_FOREIGN_PARTIAL", entityId: { in: rows.map(r => r.id) } }, select: { entityId: true, userId: true, after: true } });
    let last: typeof rows[number] | undefined, pricing: ForeignPartialAllocationPricing | undefined;
    for (const row of rows) {
      const p = readForeignPartialAllocationPricing(row.pricing);
      const expected = supplierPartialJournal(p, line.accountId, row.supplierId, row.cashAccountId, row.differenceAccountId).map(l => ({ ...l, debit: new Prisma.Decimal(l.debit), credit: new Prisma.Decimal(l.credit) }));
      const proof = audits.find(a => a.entityId === row.id && a.userId === row.createdById && (a.after as { fingerprint?: string } | null)?.fingerprint === row.fingerprint);
      if (!proof || row.position !== (last?.position || 0) + 1 || row.previousId !== (last?.id || null) || p.direction !== "PAYMENT" || canonical(p.quotation) !== canonical(readForeignLinePricing(line.foreignPricing)) || p.before.amount !== (pricing?.allocatedNativeAmount || "0.00") || p.before.baseAmount !== (pricing?.allocatedBookedPKR || "0.00") || (last && row.date < last.date) || row.date < line.journal.date || row.supplierId !== line.partyId || row.branchId !== line.journal.branchId || row.payment.journalId !== row.journalId || row.payment.supplierId !== row.supplierId || row.payment.branchId !== row.branchId || row.payment.date.getTime() !== row.date.getTime() || !row.payment.amount.eq(p.actualPKR) || !["CASH", "BANK"].includes(row.payment.method) || row.journal.module !== "supplier-foreign-partial" || row.journal.kind !== "PAYMENT" || row.journal.sourceId !== row.id || row.journal.status !== "POSTED" || row.journal.branchId !== row.branchId || row.journal.date.getTime() !== row.date.getTime() || canonical(journalShape(row.journal.lines)) !== canonical(journalShape(expected)) || ["nativeAmount", "bookedPKR", "gainPKR", "lossPKR"].some(k => row[k as "nativeAmount"].toFixed(2) !== p[k as "nativeAmount"]) || row.paidPKR.toFixed(2) !== p.actualPKR) throw conflict();
      last = row; pricing = p;
    }
    return { last, pricing };
  }
  private token(line: ForeignOriginalLine, reference: string, last?: { id: string; pricing: unknown }) {
    return digest({ lineId: line.id, journalId: line.journalId, supplierId: line.partyId, branchId: line.journal.branchId, reference, quotation: readForeignLinePricing(line.foreignPricing), previousId: last?.id || null, previousPricing: last?.pricing || null });
  }
  async candidates(query: { supplierId?: string; branchId?: string; currency?: string }, user: AuthUser) {
    this.authority(user);
    const supplierId = foreignSettlementReference(query.supplierId), branchId = foreignSettlementReference(query.branchId), currency = query.currency;
    if (!currency || currency === "PKR" || !quotationCurrencies.includes(currency)) throw new BadRequestException("Select an original foreign quotation currency");
    return this.db.$transaction(async tx => {
      const party = await this.party(tx, supplierId, branchId);
      const lines = await tx.journalLine.findMany({ where: { partyType: "supplier", partyId: supplierId, account: { code: GL.AP }, debit: 0, credit: { gt: 0 }, supplierForeignAllocation: { is: null }, supplierForeignPartialPayments: { none: { pricing: { path: ["complete"], equals: true } } }, foreignPricing: { path: ["currency"], equals: currency }, journal: { kind: "COST", status: "POSTED", branchId } }, include: foreignOriginalInclude, orderBy: [{ journal: { date: "asc" } }, { id: "asc" }], take: 100 });
      await lockForeignSettlementSources(tx, lines);
      const rows = []; let excluded = 0;
      for (const line of lines) try {
        const quotation = this.quotation(line, supplierId, branchId), source = await supplierForeignSource(tx, line), prior = await this.chain(tx, line);
        if (prior.pricing?.complete || prior.last?.position === 1000) { excluded++; continue; }
        rows.push({ lineId: line.id, reference: source.reference, source: source.field, date: prior.last?.date.toISOString() || source.date, quotation, allocatedNativeAmount: prior.pricing?.allocatedNativeAmount || "0.00", allocatedBookedPKR: prior.pricing?.allocatedBookedPKR || "0.00", remainingNativeAmount: prior.pricing?.remainingNativeAmount || quotation.amount, remainingBookedPKR: prior.pricing?.remainingBookedPKR || quotation.baseAmount, reviewToken: this.token(line, source.reference, prior.last) });
      } catch (e) { if (e instanceof ConflictException || e instanceof BadRequestException || e instanceof NotFoundException) excluded++; else throw e; }
      return { ...party, currency, paidCurrency: "PKR", rows, excluded };
    }, { maxWait: 10000, timeout: 60000 });
  }
  async details(user: AuthUser, id: string) {
    this.authority(user); foreignSettlementReference(id);
    return this.db.$transaction(async tx => {
      const row = await tx.supplierForeignPartialPayment.findUnique({ where: { id }, include: { originalJournalLine: { include: foreignOriginalInclude }, supplier: { select: { name: true } }, payment: true } });
      if (!row) throw new NotFoundException("Partial supplier payment is not confirmed");
      this.quotation(row.originalJournalLine, row.supplierId, row.branchId);
      await supplierForeignSource(tx, row.originalJournalLine, true);
      await this.chain(tx, row.originalJournalLine);
      const p = readForeignPartialAllocationPricing(row.pricing);
      return { id: row.id, settlementNumber: row.settlementNumber, date: row.date.toISOString(), supplierId: row.supplierId, branchId: row.branchId, lineId: row.originalJournalLineId, supplier: row.supplier.name, reference: row.sourceReference, currency: p.quotation.currency, nativeAmount: p.nativeAmount, bookedPKR: p.bookedPKR, paidPKR: p.actualPKR, gainPKR: p.gainPKR, lossPKR: p.lossPKR, remainingNativeAmount: p.remainingNativeAmount, remainingBookedPKR: p.remainingBookedPKR, complete: p.complete, method: row.payment.method, paymentNo: row.payment.paymentNo, calculation: p };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60000 });
  }
  async submission(user: AuthUser, key: unknown) { return this.details(user, identity(user, key)); }
  async history(user: AuthUser, query: { page?: string }) {
    this.authority(user); const page = Number(query.page || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new BadRequestException("Select a valid history page");
    const [total, rows] = await this.db.$transaction([this.db.supplierForeignPartialPayment.count(), this.db.supplierForeignPartialPayment.findMany({ skip: (page - 1) * 50, take: 50, orderBy: [{ date: "desc" }, { id: "desc" }], select: { id: true, settlementNumber: true, date: true, pricing: true, sourceReference: true, supplier: { select: { name: true } } } })]);
    return { total, rows: rows.map(({ pricing, ...row }) => { const p = readForeignPartialAllocationPricing(pricing); return { ...row, currency: p.quotation.currency, nativeAmount: p.nativeAmount, paidPKR: p.actualPKR }; }), page, pageSize: 50 };
  }
  async post(user: AuthUser, raw: unknown, key: unknown) {
    this.authority(user, true); const input = supplierPartialInput(raw), id = identity(user, key), fingerprint = digest(input); let replay = false;
    try {
      await this.db.$transaction(async tx => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 35))::text`;
        const saved = await tx.supplierForeignPartialPayment.findUnique({ where: { id } });
        if (saved) { replay = true; if (saved.createdById !== user.id || saved.fingerprint !== fingerprint) throw conflict(); return; }
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`supplier-payment:${input.supplierId}:${input.branchId}`}, 2))::text`;
        await assertBaseCurrency(tx, { currency: "PKR" }); await this.party(tx, input.supplierId, input.branchId);
        let line = await tx.journalLine.findUnique({ where: { id: input.lineId }, include: foreignOriginalInclude });
        if (!line) throw conflict();
        await lockForeignSettlementSources(tx, [line]);
        await tx.$queryRaw`SELECT id FROM "JournalLine" WHERE id=${input.lineId} FOR UPDATE`;
        line = await tx.journalLine.findUniqueOrThrow({ where: { id: input.lineId }, include: foreignOriginalInclude });
        const quotation = this.quotation(line, input.supplierId, input.branchId), source = await supplierForeignSource(tx, line), prior = await this.chain(tx, line);
        const date = new Date(input.date + "T00:00:00.000Z");
        if (this.token(line, source.reference, prior.last) !== input.reviewToken || date < line.journal.date || (prior.last && date < prior.last.date) || prior.last?.position === 1000) throw conflict();
        let p: ForeignPartialAllocationPricing;
        try { p = foreignPartialAllocationPricing({ quotation, allocatedNativeAmount: prior.pricing?.allocatedNativeAmount || "0.00", allocatedBookedPKR: prior.pricing?.allocatedBookedPKR || "0.00", nativeAmount: input.nativeAmount, roe: input.roe, direction: "PAYMENT" }); }
        catch (e) { throw new BadRequestException(e instanceof Error ? e.message : "Invalid partial allocation"); }
        const difference = p.gainPKR !== "0.00" || p.lossPKR !== "0.00";
        if (difference !== !!input.fxAccountId) throw new BadRequestException("Select a difference account exactly when an exchange difference exists");
        let cash = await this.accounting.accountByCode(input.method === "CASH" ? GL.CASH : GL.BANK, tx);
        const accountIds = [...new Set([cash.id, line.accountId, ...(input.fxAccountId ? [input.fxAccountId] : [])])].sort();
        await tx.$queryRaw(Prisma.sql`SELECT id FROM "ChartOfAccount" WHERE id IN (${Prisma.join(accountIds)}) ORDER BY id FOR SHARE`);
        cash = await tx.chartOfAccount.findUniqueOrThrow({ where: { id: cash.id } });
        const fx = input.fxAccountId ? await tx.chartOfAccount.findUnique({ where: { id: input.fxAccountId } }) : null;
        if (cash.type !== "ASSET" || (difference && (!fx || fx.type !== (p.gainPKR !== "0.00" ? "REVENUE" : "EXPENSE")))) throw new BadRequestException("Invalid cash or exchange difference account");
        const number = await this.seq.next("supplier-foreign-partial", "FXPART", tx);
        const journal = await this.accounting.postJournal({ db: tx, userId: user.id, branchId: input.branchId, date, kind: "PAYMENT", module: "supplier-foreign-partial", sourceId: id, memo: `Recorded partial supplier payment ${number}`, lines: supplierPartialJournal(p, line.accountId, input.supplierId, cash.id, input.fxAccountId) });
        const payment = await tx.payment.create({ data: { paymentNo: await this.seq.next("pay", "ZAT-PAY", tx), supplierId: input.supplierId, branchId: input.branchId, amount: p.actualPKR, date, method: input.method, journalId: journal.id, notes: `Recorded partial supplier payment ${number}` } });
        await tx.supplierForeignPartialPayment.create({ data: { id, settlementNumber: number, fingerprint, createdById: user.id, supplierId: input.supplierId, branchId: input.branchId, originalJournalLineId: line.id, position: (prior.last?.position || 0) + 1, previousId: prior.last?.id || null, paymentId: payment.id, journalId: journal.id, cashAccountId: cash.id, differenceAccountId: input.fxAccountId, sourceReference: source.reference, date, nativeAmount: p.nativeAmount, bookedPKR: p.bookedPKR, paidPKR: p.actualPKR, gainPKR: p.gainPKR, lossPKR: p.lossPKR, pricing: p } });
        await this.audit.log({ db: tx, userId: user.id, entity: "SupplierForeignPartialPayment", entityId: id, action: "POST_SUPPLIER_FOREIGN_PARTIAL", after: { fingerprint } });
      }, { maxWait: 10000, timeout: 60000 });
    } catch (e) { if (!replay && (e instanceof ConflictException || e instanceof BadRequestException || e instanceof NotFoundException)) throw new ConflictException({ code: "SUPPLIER_PARTIAL_NOT_POSTED", message: e.message }); throw e; }
    return this.details(user, id);
  }
}
