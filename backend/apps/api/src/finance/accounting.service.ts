import { money, paymentMethod, type MoneyInput } from "./money";
import { Injectable, BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../common/prisma.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { readForeignLinePricing, type ForeignPriceSide, type ForeignLineSnapshot } from "../../../../packages/config/foreign-pricing.cjs";
import { journalForeignSide } from "./journal-quotation";

export type JournalLineInput = {
  accountId: string;
  debit: MoneyInput;
  credit: MoneyInput;
  memo?: string;
  partyType?: string;
  partyId?: string;
  foreignPricing?: Prisma.InputJsonValue;
};

export const GL = {
  CASH: "1100",
  BANK: "1200",
  AR: "1300",
  AP: "2100",
  EQUITY: "3100",
  UMRAH: "4100",
  TICKET: "4200",
  HOTEL: "4300",
  TRANSPORT: "4400",
  VISA: "4500",
  SERVICE: "4600",
  COGS: "5100",
  OPEX: "5200",
} as const;

type Db = Prisma.TransactionClient | PrismaService;

@Injectable()
export class AccountingService {
  constructor(
    private prisma: PrismaService,
    private seq: SequenceService,
    private audit: AuditService,
  ) {}

  private store(db?: Db): Db {
    return db ?? this.prisma;
  }

  private async assertPostingAccounts(db: Db, lines: { accountId: string }[]) {
    const ids = [...new Set(lines.map(line => line.accountId))].sort();
    if (!ids.length || ids.some(id => typeof id !== "string" || !id)) throw new BadRequestException("Invalid journal account");
    // Hold eligibility stable until the enclosing posting transaction completes.
    const accounts = await db.$queryRaw<{ id: string; isPosting: boolean; status: string; deletedAt: Date | null }[]>(Prisma.sql`
      SELECT id, "isPosting", status, "deletedAt" FROM "ChartOfAccount"
      WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE
    `);
    if (accounts.length !== ids.length || accounts.some(a => !a.isPosting || a.status !== "ACTIVE" || a.deletedAt !== null)) {
      throw new BadRequestException("Journal accounts must be active, undeleted posting accounts");
    }
  }

  async accountByCode(code: string, db?: Db) {
    const a = await this.store(db).chartOfAccount.findUnique({ where: { code } });
    if (!a) throw new BadRequestException(`Account ${code} missing`);
    return a;
  }

  moneyAccount(method?: string) {
    return paymentMethod(method) === "BANK" ? GL.BANK : GL.CASH;
  }

  revenueCode(module?: string) {
    const m = String(module || "").toLowerCase();
    if (m === "umrah") return GL.UMRAH;
    if (m === "ticket" || m === "tickets") return GL.TICKET;
    if (m === "hotel" || m === "reservation" || m === "star") return GL.HOTEL;
    if (m === "transport") return GL.TRANSPORT;
    if (m === "visa") return GL.VISA;
    if (m === "service" || m === "services") return GL.SERVICE;
    return GL.SERVICE;
  }

  async alreadyPosted(module: string, sourceId: string, kind: string, db?: Db) {
    if (!sourceId) return false;
    const hit = await this.store(db).journalEntry.findFirst({
      where: { module, sourceId, kind, status: "POSTED" },
    });
    return Boolean(hit);
  }

  async postJournal(params: {
    id?: string;
    date: Date;
    memo: string;
    branchId?: string | null;
    lines: JournalLineInput[];
    userId: string;
    kind?: string;
    module?: string;
    sourceId?: string;
    status?: "DRAFT" | "POSTED";
    db?: Db;
  }): Promise<Prisma.JournalEntryGetPayload<{ include: { lines: true } }>> {
    if (!params.db) return this.prisma.$transaction(tx => this.postJournal({ ...params, db: tx }));
    const db = this.store(params.db);
    const lines = (params.lines || []).map((l) => ({
      ...l,
      debit: money(l.debit ?? 0),
      credit: money(l.credit ?? 0),
    }));
    if (lines.length < 2) throw new BadRequestException("Journal needs at least two lines");
    for (const l of lines) {
      if (l.debit.greaterThan(0) && l.credit.greaterThan(0)) throw new BadRequestException("A line cannot be both debit and credit");
      if (l.debit.isZero() && l.credit.isZero()) throw new BadRequestException("Each line needs a debit or a credit");
      if (l.foreignPricing !== undefined) {
        try {
          const quotation = readForeignLinePricing(l.foreignPricing);
          if (!quotation || !money(quotation.baseAmount).equals(l.debit.plus(l.credit))) throw new Error("Foreign journal conversion must match its PKR line");
        } catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "Invalid foreign journal quotation"); }
      }
    }
    const debit = lines.reduce((sum, line) => sum.plus(line.debit), new Prisma.Decimal(0));
    const credit = lines.reduce((sum, line) => sum.plus(line.credit), new Prisma.Decimal(0));
    if (!debit.equals(credit)) throw new BadRequestException("Journal is not balanced");
    const status = params.status || "POSTED";
    // Supplier-credit receipts hold an exclusive party lock while checking their limit.
    // Every posting that changes that limit participates in the same row-lock protocol.
    const suppliers = [...new Set(lines.filter(l => l.partyType === "supplier" && l.partyId).map(l => l.partyId!))].sort();
    if (suppliers.length) await db.$queryRaw(Prisma.sql`SELECT id FROM "Supplier" WHERE id IN (${Prisma.join(suppliers)}) ORDER BY id FOR SHARE`);
    await this.assertPostingAccounts(db, lines);
    const entryNumber = await this.seq.next("jv", "ZAT-JV", db);
    const entry = await db.journalEntry.create({
      data: {
        id: params.id,
        entryNumber,
        date: params.date,
        memo: params.memo,
        status,
        kind: params.kind || "MANUAL",
        module: params.module,
        sourceId: params.sourceId,
        postedAt: status === "POSTED" ? new Date() : null,
        branchId: params.branchId,
        lines: { create: lines.map(line => ({ ...line, debit: line.debit.toFixed(2), credit: line.credit.toFixed(2) })) },
      },
      include: { lines: true },
    });
    await this.audit.log({ userId: params.userId, action: status === "POSTED" ? "POST" : "CREATE", entity: "journalEntry", entityId: entry.id, db });
    return entry;
  }

  async postExisting(id: string, userId: string) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "JournalEntry" WHERE id = ${id} FOR UPDATE`;
      const j = await tx.journalEntry.findUnique({ where: { id }, include: { lines: true } });
      if (!j || j.status !== "DRAFT") throw new BadRequestException("Only draft journals can be posted");
      const debit = j.lines.reduce((sum, line) => sum.plus(line.debit), new Prisma.Decimal(0));
      const credit = j.lines.reduce((sum, line) => sum.plus(line.credit), new Prisma.Decimal(0));
      if (j.lines.length < 2 || !debit.greaterThan(0) || !debit.equals(credit)) throw new BadRequestException("Journal is not balanced");
      await this.assertPostingAccounts(tx, j.lines);
      const claimed = await tx.journalEntry.updateMany({ where: { id, status: "DRAFT" }, data: { status: "POSTED", postedAt: new Date() } });
      if (claimed.count !== 1) throw new BadRequestException("Journal status changed");
      await this.audit.log({ userId, action: "POST", entity: "journalEntry", entityId: id, db: tx });
      return tx.journalEntry.findUnique({ where: { id } });
    });
  }

  async reverse(id: string, userId: string) {
    return this.prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Supplier" WHERE id IN (SELECT "partyId" FROM "JournalLine" WHERE "journalId"=${id} AND "partyType"='supplier') ORDER BY id FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "JournalEntry" WHERE id=${id} FOR UPDATE`;
    const j = await tx.journalEntry.findUnique({ where: { id }, include: { lines: true } });
    if (!j || j.status !== "POSTED") throw new BadRequestException("Only posted journals can be reversed");
    if (!["MANUAL", "OPENING", "ADJUSTMENT"].includes(j.kind)) throw new BadRequestException("Use the source module refund or cancellation workflow for business journals");
    if (await tx.auditLog.findFirst({ where: { entity: "FinanceAction", action: "SUPPLIER_CREDIT_RECEIPT", entityId: { in: j.lines.map(l => l.id) } }, select: { id: true } })) throw new BadRequestException("This supplier credit has recorded returns; use its financial recovery workflow");
    const claimed = await tx.journalEntry.updateMany({ where: { id, status: "POSTED" }, data: { status: "REVERSED" } });
    if (claimed.count !== 1) throw new BadRequestException("Journal already reversed");
    const rev = await this.postJournal({
      db: tx,
      date: new Date(Math.max(Date.now(), j.date.getTime())),
      memo: `Reversal of ${j.entryNumber}`,
      branchId: j.branchId,
      userId,
      kind: "REVERSAL",
      module: j.module || undefined,
      sourceId: j.sourceId || undefined,
      lines: j.lines.map((l) => ({
        accountId: l.accountId,
        debit: l.credit,
        credit: l.debit,
        memo: "Reversal",
        partyType: l.partyType || undefined,
        partyId: l.partyId || undefined,
        ...(l.foreignPricing ? { foreignPricing: l.foreignPricing as Prisma.InputJsonValue } : {}),
      })),
    });
    await tx.journalEntry.update({ where: { id }, data: { status: "REVERSED", reversedOfId: rev.id } });
    return rev;
    });
  }

  async postSale(opts: {
    quotation?: ForeignPriceSide;
    userId: string;
    module: string;
    sourceId: string;
    amount: MoneyInput;
    customerId?: string | null;
    branchId?: string | null;
    date?: Date;
    memo?: string;
    db?: Db;
  }) {
    const amount = money(opts.amount);
    if (amount.isZero()) return null;
    if (await this.alreadyPosted(opts.module, opts.sourceId, "SALE", opts.db)) return null;
    const ar = await this.accountByCode(GL.AR, opts.db);
    const rev = await this.accountByCode(this.revenueCode(opts.module), opts.db);
    return this.postJournal({
      date: opts.date || new Date(),
      memo: opts.memo || `${opts.module} sale`,
      branchId: opts.branchId,
      userId: opts.userId,
      kind: "SALE",
      module: opts.module,
      sourceId: opts.sourceId,
      db: opts.db,
      lines: [
        { accountId: ar.id, debit: amount, credit: 0, partyType: "customer", partyId: opts.customerId || undefined, ...(opts.quotation ? { foreignPricing: journalForeignSide(opts.quotation) } : {}) },
        { accountId: rev.id, debit: 0, credit: amount, ...(opts.quotation ? { foreignPricing: journalForeignSide(opts.quotation) } : {}) },
      ],
    });
  }

  async postCost(opts: {
    quotation?: ForeignPriceSide;
    userId: string;
    module: string;
    sourceId: string;
    amount: MoneyInput;
    supplierId?: string | null;
    branchId?: string | null;
    date?: Date;
    memo?: string;
    db?: Db;
  }) {
    const amount = money(opts.amount);
    if (amount.isZero()) return null;
    if (await this.alreadyPosted(opts.module, opts.sourceId, "COST", opts.db)) return null;
    const cogs = await this.accountByCode(GL.COGS, opts.db);
    const ap = await this.accountByCode(GL.AP, opts.db);
    return this.postJournal({
      date: opts.date || new Date(),
      memo: opts.memo || `${opts.module} cost`,
      branchId: opts.branchId,
      userId: opts.userId,
      kind: "COST",
      module: opts.module,
      sourceId: opts.sourceId,
      db: opts.db,
      lines: [
        { accountId: cogs.id, debit: amount, credit: 0, ...(opts.quotation ? { foreignPricing: journalForeignSide(opts.quotation) } : {}) },
        { accountId: ap.id, debit: 0, credit: amount, partyType: "supplier", partyId: opts.supplierId || undefined, ...(opts.quotation ? { foreignPricing: journalForeignSide(opts.quotation) } : {}) },
      ],
    });
  }

  async postReceipt(opts: {
    nominalQuotations?: ForeignLineSnapshot[];
    userId: string;
    db?: Db;
    amount: MoneyInput;
    method?: string;
    customerId?: string | null;
    branchId?: string | null;
    date?: Date;
    memo?: string;
    sourceId?: string;
    module?: string;
  }) {
    const amount = money(opts.amount, true);
    if (opts.nominalQuotations && (!opts.nominalQuotations.length || opts.nominalQuotations.length > 100 || !opts.nominalQuotations.reduce((sum, quote) => sum.plus(money(quote.baseAmount, true)), new Prisma.Decimal(0)).equals(amount))) throw new BadRequestException("Original quoted receipt lines must equal the booked receipt amount");
    const cash = await this.accountByCode(this.moneyAccount(opts.method), opts.db);
    const ar = await this.accountByCode(GL.AR, opts.db);
    return this.postJournal({
      db: opts.db,
      date: opts.date || new Date(),
      memo: opts.memo || "Customer receipt",
      branchId: opts.branchId,
      userId: opts.userId,
      kind: "RECEIPT",
      module: opts.module || "accounts",
      sourceId: opts.sourceId,
      lines: opts.nominalQuotations ? opts.nominalQuotations.flatMap(quotation => [
        { accountId: cash.id, debit: money(quotation.baseAmount, true), credit: 0, foreignPricing: quotation },
        { accountId: ar.id, debit: 0, credit: money(quotation.baseAmount, true), partyType: "customer", partyId: opts.customerId || undefined, foreignPricing: quotation },
      ]) : [
        { accountId: cash.id, debit: amount, credit: 0 },
        { accountId: ar.id, debit: 0, credit: amount, partyType: "customer", partyId: opts.customerId || undefined },
      ],
    });
  }

  async postPayment(opts: {
    userId: string;
    db?: Db;
    amount: MoneyInput;
    method?: string;
    supplierId?: string | null;
    branchId?: string | null;
    date?: Date;
    memo?: string;
    sourceId?: string;
    module?: string;
  }) {
    const amount = money(opts.amount, true);
    const cash = await this.accountByCode(this.moneyAccount(opts.method), opts.db);
    const ap = await this.accountByCode(GL.AP, opts.db);
    return this.postJournal({
      db: opts.db,
      date: opts.date || new Date(),
      memo: opts.memo || "Supplier payment",
      branchId: opts.branchId,
      userId: opts.userId,
      kind: "PAYMENT",
      module: opts.module || "accounts",
      sourceId: opts.sourceId,
      lines: [
        { accountId: ap.id, debit: amount, credit: 0, partyType: "supplier", partyId: opts.supplierId || undefined },
        { accountId: cash.id, debit: 0, credit: amount },
      ],
    });
  }

  async postRefund(opts: {
    userId: string;
    amount: MoneyInput;
    module: string;
    sourceId: string;
    customerId?: string | null;
    branchId?: string | null;
    date?: Date;
    memo?: string;
    db?: Db;
  }) {
    const amount = money(opts.amount, true);
    const ar = await this.accountByCode(GL.AR, opts.db);
    const rev = await this.accountByCode(this.revenueCode(opts.module), opts.db);
    return this.postJournal({
      date: opts.date || new Date(),
      memo: opts.memo || `${opts.module} refund`,
      branchId: opts.branchId,
      userId: opts.userId,
      kind: "REFUND",
      db: opts.db,
      module: opts.module,
      sourceId: opts.sourceId,
      lines: [
        { accountId: rev.id, debit: amount, credit: 0 },
        { accountId: ar.id, debit: 0, credit: amount, partyType: "customer", partyId: opts.customerId || undefined },
      ],
    });
  }

  async postOpening(opts: {
    userId: string;
    accountId: string;
    debit: MoneyInput;
    credit: MoneyInput;
    date?: Date;
    memo?: string;
    branchId?: string | null;
  }) {
    const debit = money(opts.debit ?? 0);
    const credit = money(opts.credit ?? 0);
    if (debit.isZero() === credit.isZero()) {
      throw new BadRequestException("Opening needs a debit or a credit, not both");
    }
    const equity = await this.accountByCode(GL.EQUITY);
    return this.postJournal({
      date: opts.date || new Date(),
      memo: opts.memo || "Opening balance",
      branchId: opts.branchId,
      userId: opts.userId,
      kind: "OPENING",
      module: "accounts",
      sourceId: opts.accountId,
      lines: debit.greaterThan(0)
        ? [
            { accountId: opts.accountId, debit, credit: 0, memo: "Opening" },
            { accountId: equity.id, debit: 0, credit: debit, memo: "Opening equity" },
          ]
        : [
            { accountId: equity.id, debit: credit, credit: 0, memo: "Opening equity" },
            { accountId: opts.accountId, debit: 0, credit, memo: "Opening" },
          ],
    });
  }

  async postAdjustment(opts: {
    userId: string;
    lines: JournalLineInput[];
    memo: string;
    branchId?: string | null;
    date?: Date;
  }) {
    return this.postJournal({
      date: opts.date || new Date(),
      memo: opts.memo,
      branchId: opts.branchId,
      userId: opts.userId,
      kind: "ADJUSTMENT",
      module: "accounts",
      lines: opts.lines,
    });
  }

  async postExpense(opts: {
    userId: string;
    db?: Db;
    amount: MoneyInput;
    category?: string;
    branchId?: string | null;
    date?: Date;
  }) {
    const amount = money(opts.amount, true);
    const exp = await this.accountByCode(GL.OPEX, opts.db);
    const cash = await this.accountByCode(GL.CASH, opts.db);
    return this.postJournal({
      db: opts.db,
      date: opts.date || new Date(),
      memo: opts.category || "Expense",
      branchId: opts.branchId,
      userId: opts.userId,
      kind: "EXPENSE",
      module: "accounts",
      lines: [
        { accountId: exp.id, debit: amount, credit: 0 },
        { accountId: cash.id, debit: 0, credit: amount },
      ],
    });
  }

  async trialBalance(asOf?: Date) {
    const accounts = await this.prisma.chartOfAccount.findMany({ where: { isPosting: true, deletedAt: null }, orderBy: { code: "asc" } });
    const cutoff = asOf || new Date();
    const sums = await this.prisma.journalLine.groupBy({
      by: ["accountId"],
      where: { accountId: { in: accounts.map(a => a.id) }, journal: { status: { in: ["POSTED", "REVERSED"] }, date: { lte: cutoff } } },
      _sum: { debit: true, credit: true },
    });
    const byAccount = new Map(sums.map(row => [row.accountId, row._sum]));
    const rows = [];
    for (const a of accounts) {
      const debit = new Prisma.Decimal(byAccount.get(a.id)?.debit ?? 0);
      const credit = new Prisma.Decimal(byAccount.get(a.id)?.credit ?? 0);
      rows.push({ code: a.code, name: a.name, type: a.type, debit: debit.toFixed(2), credit: credit.toFixed(2), balance: debit.minus(credit).toFixed(2) });
    }
    const totDr = rows.reduce((s, r) => s.plus(r.debit), new Prisma.Decimal(0));
    const totCr = rows.reduce((s, r) => s.plus(r.credit), new Prisma.Decimal(0));
    return { rows, totals: { debit: totDr.toFixed(2), credit: totCr.toFixed(2), balanced: totDr.equals(totCr) } };
  }

  async profitLoss(from: Date, to: Date) {
    const accounts = await this.prisma.chartOfAccount.findMany({ where: { type: { in: ["REVENUE", "EXPENSE"] }, deletedAt: null } });
    const sums = await this.prisma.journalLine.groupBy({
      by: ["accountId"],
      where: { accountId: { in: accounts.map(a => a.id) }, journal: { status: { in: ["POSTED", "REVERSED"] }, date: { gte: from, lte: to } } },
      _sum: { debit: true, credit: true },
    });
    const byAccount = new Map(sums.map(row => [row.accountId, row._sum]));
    const rows = [];
    for (const a of accounts) {
      const debit = new Prisma.Decimal(byAccount.get(a.id)?.debit ?? 0);
      const credit = new Prisma.Decimal(byAccount.get(a.id)?.credit ?? 0);
      rows.push({
        code: a.code,
        name: a.name,
        type: a.type,
        amount: (a.type === "REVENUE" ? credit.minus(debit) : debit.minus(credit)).toFixed(2),
      });
    }
    const income = rows.filter((r) => r.type === "REVENUE").reduce((s, r) => s.plus(r.amount), new Prisma.Decimal(0));
    const expense = rows.filter((r) => r.type === "EXPENSE").reduce((s, r) => s.plus(r.amount), new Prisma.Decimal(0));
    return { rows, income: income.toFixed(2), expense: expense.toFixed(2), net: income.minus(expense).toFixed(2) };
  }

  async partyLedger(partyType: string, partyId: string) {
    const lines = await this.prisma.journalLine.findMany({
      where: { partyType, partyId, journal: { status: { in: ["POSTED", "REVERSED"] } } },
      include: { journal: true, account: true },
      orderBy: { journal: { date: "asc" } },
    });
    let run = new Prisma.Decimal(0);
    return lines.map((l) => {
      run = run.plus(l.debit).minus(l.credit);
      return {
        date: l.journal.date,
        entryNumber: l.journal.entryNumber,
        memo: l.memo || l.journal.memo,
        account: l.account.code,
        debit: new Prisma.Decimal(l.debit).toFixed(2),
        credit: new Prisma.Decimal(l.credit).toFixed(2),
        running: run.toFixed(2),
      };
    });
  }

  async arAp(partyType: "customer" | "supplier") {
    const arApCode = partyType === "customer" ? GL.AR : GL.AP;
    const acc = await this.accountByCode(arApCode);
    const lines = await this.prisma.journalLine.findMany({
      where: { accountId: acc.id, partyType, journal: { status: { in: ["POSTED", "REVERSED"] } } },
    });
    const map: Record<string, Prisma.Decimal> = {};
    for (const l of lines) {
      const id = l.partyId || "unknown";
      map[id] = (map[id] ?? new Prisma.Decimal(0)).plus(l.debit).minus(l.credit);
    }
    return Object.entries(map)
      .map(([partyId, balance]) => ({ partyId, balance: (partyType === "supplier" ? balance.negated() : balance).toFixed(2) }))
      .filter((r) => !new Prisma.Decimal(r.balance).isZero());
  }
}
