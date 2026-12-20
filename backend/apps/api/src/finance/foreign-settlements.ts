import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import type { SequenceService } from "../common/sequence.service";
import type { AuditService } from "../common/audit.service";
import type { AccountingService } from "./accounting.service";
import { GL } from "./accounting.service";
import type { AuthUser } from "../auth/auth.types";
import { assertPeopleLinksInBranch } from "../auth/record-scope";
import { submissionId } from "../common/submission-id";
import { assertBaseCurrency } from "./base-currency";
import { ReceiptOperations } from "./receipt-operations";
import { foreignSettlementAuthority, foreignSettlementInput, foreignSettlementFingerprint, foreignSettlementReference } from "./foreign-settlement-input";
import { foreignOriginalInclude, foreignSaleModules, foreignSourceIdentity, lockForeignSettlementSources, readForeignSettlementSource, foreignLineReviewToken, type ForeignOriginalLine } from "./foreign-settlement-sources";
import { readForeignLinePricing, quotationCurrencies } from "../../../../packages/config/foreign-pricing.cjs";
import { foreignSettlementPricing } from "../../../../packages/config/foreign-settlement-pricing.cjs";
import { readForeignSettlement } from "./foreign-settlement-proof";

const identity = (user: AuthUser, key: unknown) => "fs_" + submissionId("foreign-settlement", [user.id], key).split(":")[1];
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const dbConflict = () => new ConflictException("Refresh and review the complete original foreign receivable lines");

export class ForeignSettlements {
  constructor(private db: PrismaService, private seq: SequenceService, private audit: AuditService, private accounting: AccountingService) {}
  private get receipts() { return new ReceiptOperations(this.db, this.seq, this.audit, this.accounting); }
  private async party(tx: Prisma.TransactionClient, customerId: string, branchId: string) {
    await tx.$queryRaw`SELECT id FROM "Branch" WHERE id=${branchId} FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "Customer" WHERE id=${customerId} FOR SHARE`;
    const branch = await tx.branch.findUnique({ where: { id: branchId } }), customer = await tx.customer.findUnique({ where: { id: customerId } });
    if (!branch || branch.status !== "ACTIVE" || !customer || customer.deletedAt) throw new NotFoundException("Settlement party or branch is unavailable");
    await assertPeopleLinksInBranch(tx, { customerId }, branchId);
    return { customer: customer.fullName, branch: branch.name };
  }
  private eligible(line: ForeignOriginalLine, customerId: string, branchId: string, currency: string) {
    const quote = readForeignLinePricing(line.foreignPricing);
    if (line.foreignSettlementAllocation || !quote || quote.currency !== currency || quote.amount === "0.00" || line.account.code !== GL.AR || line.account.type !== "ASSET" || line.partyType !== "customer" || line.partyId !== customerId || line.journal.branchId !== branchId || line.journal.status !== "POSTED" || line.journal.kind !== "SALE" || !line.credit.isZero() || line.debit.toFixed(2) !== quote.baseAmount || line.debit.lessThanOrEqualTo(0)) throw dbConflict();
    return quote;
  }
  async candidates(query: { customerId?: string; branchId?: string; currency?: string }, user: AuthUser) {
    foreignSettlementAuthority(user);
    const customerId = foreignSettlementReference(query.customerId), branchId = foreignSettlementReference(query.branchId), currency = query.currency;
    if (!currency || currency === "PKR" || !quotationCurrencies.includes(currency)) throw new BadRequestException("Select an original foreign quotation currency");
    return this.db.$transaction(async tx => {
      const party = await this.party(tx, customerId, branchId);
      const lines = await tx.journalLine.findMany({ where: { partyType: "customer", partyId: customerId, debit: { gt: 0 }, credit: 0, account: { code: GL.AR }, foreignSettlementAllocation: { is: null }, foreignPartialReceipts: { none: {} }, foreignPricing: { path: ["currency"], equals: currency }, journal: { branchId, kind: "SALE", status: "POSTED", module: { in: foreignSaleModules } } }, include: foreignOriginalInclude, orderBy: [{ journal: { date: "asc" } }, { id: "asc" }], take: 100 });
      await lockForeignSettlementSources(tx, lines);
      const sources = new Map<string, Awaited<ReturnType<typeof readForeignSettlementSource>> | null>();
      const rows: { lineId: string; invoiceKey: string; reference: string; source: string; date: string; quotation: NonNullable<ReturnType<typeof readForeignLinePricing>>; reviewToken: string }[] = [];
      let excluded = 0;
      for (const line of lines) {
        try {
          const quotation = this.eligible(line, customerId, branchId, currency), sourceKey = foreignSourceIdentity(line).key;
          if (!sources.has(sourceKey)) {
            try { sources.set(sourceKey, await readForeignSettlementSource(tx, this.receipts, user, line)); }
            catch (error) { if (error instanceof ConflictException || error instanceof NotFoundException || error instanceof BadRequestException) sources.set(sourceKey, null); else throw error; }
          }
          const source = sources.get(sourceKey);
          if (!source || source.customerId !== customerId || source.branchId !== branchId) { excluded++; continue; }
          rows.push({ lineId: line.id, invoiceKey: source.key, reference: source.reference, source: source.field, date: source.date, quotation, reviewToken: foreignLineReviewToken(line, source) });
        } catch (error) { if (error instanceof ConflictException || error instanceof BadRequestException) excluded++; else throw error; }
      }
      return { ...party, rows, excluded, limit: 100, selectionLimit: 100, invoiceLimit: 25, currency, receivedCurrency: "PKR" };
    }, { maxWait: 10000, timeout: 60000 });
  }
  async submission(user: AuthUser, key: unknown) {
    foreignSettlementAuthority(user);
    return this.details(user, identity(user, key));
  }
  async details(user: AuthUser, id: string) {
    foreignSettlementAuthority(user);
    return this.db.$transaction(tx => readForeignSettlement(tx, foreignSettlementReference(id)), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }
  async history(user: AuthUser, query: { page?: string }) {
    foreignSettlementAuthority(user);
    const page = Number(query.page || "1");
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new BadRequestException("Select a valid settlement page");
    const [total, rows] = await this.db.$transaction([this.db.foreignSettlement.count(), this.db.foreignSettlement.findMany({ orderBy: [{ date: "desc" }, { id: "desc" }], skip: (page - 1) * 50, take: 50, select: { id: true, settlementNumber: true, date: true, currency: true, nativeAmount: true, receivedPKR: true, method: true, customer: { select: { fullName: true } } } })]);
    return { total, rows, page, pageSize: 50 };
  }
  async post(user: AuthUser, raw: unknown, key: unknown) {
    foreignSettlementAuthority(user, true);
    const input = foreignSettlementInput(raw), id = identity(user, key), fingerprint = foreignSettlementFingerprint(input);
    let replay = false;
    try { return await this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 29))::text`;
      const prior = await tx.foreignSettlement.findUnique({ where: { id } });
      if (prior) {
        replay = true;
        if (prior.fingerprint !== fingerprint || prior.createdById !== user.id) throw new ConflictException("Foreign settlement request changed; review the saved settlement");
        return readForeignSettlement(tx, id);
      }
      await assertBaseCurrency(tx, { currency: "PKR" }); await this.party(tx, input.customerId, input.branchId);
      const ids = input.lines.map(row => row.lineId);
      let lines = await tx.journalLine.findMany({ where: { id: { in: ids } }, include: foreignOriginalInclude });
      if (lines.length !== ids.length) throw dbConflict();
      const identities = new Map(lines.map(line => [line.id, foreignSourceIdentity(line).key]));
      if (new Set(identities.values()).size > 25) throw new BadRequestException("Select balances from at most 25 invoices in one settlement");
      await lockForeignSettlementSources(tx, lines);
      if (await tx.foreignPartialReceipt.findFirst({ where: { originalJournalLineId: { in: ids } }, select: { id: true } })) throw dbConflict();
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "JournalLine" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`);
      lines = await tx.journalLine.findMany({ where: { id: { in: ids } }, include: foreignOriginalInclude });
      const sources = new Map<string, Awaited<ReturnType<typeof readForeignSettlementSource>>>();
      for (const line of lines) {
        this.eligible(line, input.customerId, input.branchId, input.currency);
        const sourceKey = foreignSourceIdentity(line).key;
        if (identities.get(line.id) !== sourceKey) throw dbConflict();
        if (!sources.has(sourceKey)) sources.set(sourceKey, await readForeignSettlementSource(tx, this.receipts, user, line));
        const source = sources.get(sourceKey)!;
        if (source.customerId !== input.customerId || source.branchId !== input.branchId || foreignLineReviewToken(line, source) !== input.lines.find(row => row.lineId === line.id)!.reviewToken || new Date(input.date).getTime() < new Date(source.date).getTime()) throw dbConflict();
      }
      let pricing: ReturnType<typeof foreignSettlementPricing>;
      try { pricing = foreignSettlementPricing({ currency: input.currency, roe: input.roe, lines: lines.map(line => ({ lineId: line.id, quotation: readForeignLinePricing(line.foreignPricing) })) }); }
      catch { throw new BadRequestException("Selected native amounts or converted PKR receipt exceed the supported range"); }
      const gain = new Prisma.Decimal(pricing.gainPKR), loss = new Prisma.Decimal(pricing.lossPKR), hasFx = gain.plus(loss).greaterThan(0);
      if (hasFx !== !!input.fxAccountId) throw new BadRequestException("Select the explicit gain/loss ledger only when a rate difference exists");
      const cash = await this.accounting.accountByCode(input.method === "CASH" ? GL.CASH : GL.BANK, tx);
      const accountIds = [...new Set([cash.id, ...lines.map(line => line.accountId), ...(input.fxAccountId ? [input.fxAccountId] : [])])].sort();
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "ChartOfAccount" WHERE id IN (${Prisma.join(accountIds)}) ORDER BY id FOR SHARE`);
      const fxAccount = input.fxAccountId ? await tx.chartOfAccount.findUnique({ where: { id: input.fxAccountId } }) : null;
      if (cash.type !== "ASSET" || (hasFx && (!fxAccount || fxAccount.type !== (gain.greaterThan(0) ? "REVENUE" : "EXPENSE") || !fxAccount.isPosting || fxAccount.status !== "ACTIVE"))) throw new BadRequestException("Select an active posting ledger of the required gain/loss type");
      const settlementNumber = await this.seq.next("foreign-settlement", "FXREC", tx), date = new Date(input.date + "T00:00:00.000Z");
      const fxJournalId = hasFx ? "fx_" + id : null;
      if (fxJournalId && await tx.journalEntry.findUnique({ where: { id: fxJournalId } })) throw new ConflictException("Unlinked settlement journal evidence requires review");
      if (hasFx) await this.accounting.postJournal({ id: fxJournalId!, db: tx, userId: user.id, branchId: input.branchId, date, kind: "FX_SETTLEMENT", module: "foreign-settlement", sourceId: id, memo: `Recorded PKR settlement difference ${settlementNumber}`, lines: gain.greaterThan(0) ? [{ accountId: cash.id, debit: gain, credit: 0 }, { accountId: fxAccount!.id, debit: 0, credit: gain }] : [{ accountId: fxAccount!.id, debit: loss, credit: 0 }, { accountId: cash.id, debit: 0, credit: loss }] });
      const allocations: { id: string; receiptId: string; originalJournalLineId: string; nativeAmount: string; bookedPKR: string; receivedPKR: string; originalQuotation: Prisma.InputJsonValue }[] = [];
      const referenceSnapshots: { lineId: string; source: string; sourceId: string; reference: string }[] = [];
      const grouped = new Map<string, typeof pricing.allocations>();
      for (const allocation of pricing.allocations) { const source = foreignSourceIdentity(lines.find(row => row.id === allocation.lineId)!); const group = grouped.get(source.key) || []; group.push(allocation); grouped.set(source.key, group); }
      for (const [sourceKey, group] of grouped) {
        const source = sources.get(sourceKey)!;
        const booked = group.reduce((sum, allocation) => sum.plus(allocation.bookedPKR), new Prisma.Decimal(0));
        const receipt = await this.receipts.createForeignAllocationInTransaction(tx, { [source.field]: source.id, customerId: input.customerId, branchId: input.branchId, amount: booked, method: input.method, notes: `Foreign settlement ${settlementNumber}` }, user, sha(id + ":" + sourceKey), date, group.map(allocation => allocation.quotation));
        for (const allocation of group) {
        const line = lines.find(row => row.id === allocation.lineId)!;
        allocations.push({ id: "fsa_" + sha(id + ":" + line.id), receiptId: receipt.id, originalJournalLineId: line.id, nativeAmount: allocation.nativeAmount, bookedPKR: allocation.bookedPKR, receivedPKR: allocation.receivedPKR, originalQuotation: allocation.quotation });
        referenceSnapshots.push({ lineId: line.id, source: source.field, sourceId: source.id, reference: source.reference });
        }
      }
      await tx.foreignSettlement.create({ data: { id, settlementNumber, fingerprint, date, customerId: input.customerId, branchId: input.branchId, createdById: user.id, currency: pricing.currency, roe: pricing.roe, nativeAmount: pricing.nativeAmount, bookedPKR: pricing.bookedPKR, receivedPKR: pricing.receivedPKR, gainPKR: pricing.gainPKR, lossPKR: pricing.lossPKR, method: input.method, cashAccountId: cash.id, gainAccountId: gain.greaterThan(0) ? fxAccount!.id : null, lossAccountId: loss.greaterThan(0) ? fxAccount!.id : null, fxJournalId, pricing: { version: 1, calculation: pricing, sources: referenceSnapshots }, allocations: { create: allocations } } });
      await this.audit.log({ db: tx, userId: user.id, action: "POST_FOREIGN_SETTLEMENT", entity: "ForeignSettlement", entityId: id, after: { fingerprint, allocationCount: allocations.length } });
      return readForeignSettlement(tx, id);
    }, { maxWait: 10000, timeout: 60000 }); }
    catch (error) { if (!replay && error instanceof ConflictException) throw new ConflictException({ code: "FOREIGN_SETTLEMENT_NOT_POSTED", message: error.message }); throw error; }
  }
}
