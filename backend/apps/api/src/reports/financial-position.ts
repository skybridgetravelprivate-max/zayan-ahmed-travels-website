import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import { GL } from "../finance/accounting.service";
import { accountSubtree } from "./period-trial-balance";

const posted = { status: { in: ["POSTED", "REVERSED"] as ("POSTED" | "REVERSED")[] } };
export const financialReportBasis: Record<string, string> = {
  "balance-sheet": "Posted ledger through the selected UTC end day, including reversals. Unclosed income less expenses is shown separately; no closing journal is created.",
  "daily-cash-flow": "Posted cash control account 1100 and its descendants, by UTC day, including reversals and manual journals. Opening and closing use debit minus credit; unposted account-master opening amounts are excluded.",
  "daily-bank-flow": "Posted bank control account 1200 and its descendants, by UTC day, including reversals and manual journals. Opening and closing use debit minus credit; this is ledger movement, not a bank statement or provider reconciliation.",
};

function endOfWindow(to: string) {
  const until = new Date(to + "T00:00:00.000Z"); until.setUTCDate(until.getUTCDate() + 1); return until;
}

/** Gross daily ledger movements, including zero-movement days and carried balances. */
export async function dailyControlFlow(db: PrismaService, key: string, q: Record<string, string>) {
  if (!q.from || !q.to) throw new BadRequestException("Select both daily flow dates");
  const from = new Date(q.from + "T00:00:00.000Z"), until = endOfWindow(q.to);
  const days = (until.getTime() - from.getTime()) / 86400000;
  if (!Number.isInteger(days) || days < 1 || days > 366) throw new BadRequestException("Select a daily flow window of at most 366 days");
  const code = key === "daily-cash-flow" ? GL.CASH : GL.BANK;
  return db.$transaction(async tx => {
    // Historical inactive/deleted accounts still own their posted ledger history.
    const accounts = await tx.chartOfAccount.findMany({ select: { id: true, parentId: true, code: true, name: true }, take: 50001 });
    if (accounts.length > 50000) throw new BadRequestException("Account hierarchy exceeds the report limit");
    const root = accounts.find(account => account.code === code);
    if (!root) throw new NotFoundException("Control account unavailable");
    const ids = [...accountSubtree(accounts, root.id)];
    const opening = await tx.journalLine.aggregate({ where: { accountId: { in: ids }, journal: { ...posted, date: { lt: from } } }, _sum: { debit: true, credit: true } });
    const movements = await tx.$queryRaw<{ day: string; debit: string; credit: string }[]>(Prisma.sql`
      SELECT to_char(j.date, 'YYYY-MM-DD') AS day, SUM(l.debit)::text AS debit, SUM(l.credit)::text AS credit
      FROM "JournalLine" l JOIN "JournalEntry" j ON j.id=l."journalId"
      WHERE l."accountId" IN (${Prisma.join(ids)}) AND j.status IN ('POSTED','REVERSED')
        AND j.date >= ${q.from + "T00:00:00.000"}::timestamp
        AND j.date < (${q.to}::date + INTERVAL '1 day')
      GROUP BY to_char(j.date, 'YYYY-MM-DD') ORDER BY day
    `);
    const byDay = new Map(movements.map(row => [row.day, row]));
    let balance = new Prisma.Decimal(opening._sum.debit ?? 0).minus(opening._sum.credit ?? 0);
    return Array.from({ length: days }, (_, index) => {
      const dateUTC = new Date(from.getTime() + index * 86400000).toISOString().slice(0, 10), movement = byDay.get(dateUTC);
      const debit = new Prisma.Decimal(movement?.debit ?? 0), credit = new Prisma.Decimal(movement?.credit ?? 0), openingBalance = balance;
      balance = balance.plus(debit).minus(credit);
      return { account: `${root.code} ${root.name}`, dateUTC, openingBalance: openingBalance.toFixed(2), debit: debit.toFixed(2), credit: credit.toFixed(2), closingBalance: balance.toFixed(2) };
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

/** Financial position plus the unclosed ledger result, without manufacturing equity postings. */
export async function balanceSheet(db: PrismaService, q: Record<string, string>) {
  if (!q.to) throw new BadRequestException("Select a balance sheet cutoff date");
  return db.$transaction(async tx => {
    const accounts = await tx.chartOfAccount.findMany({ select: { id: true, code: true, name: true, type: true }, orderBy: { code: "asc" }, take: 50001 });
    if (accounts.length > 49990) throw new BadRequestException("Balance sheet exceeds the report limit");
    const groups = await tx.journalLine.groupBy({ by: ["accountId"], where: { journal: { ...posted, date: { lt: endOfWindow(q.to) } } }, _sum: { debit: true, credit: true } });
    const sums = new Map(groups.map(group => [group.accountId, group._sum]));
    const totals = { ASSET: new Prisma.Decimal(0), LIABILITY: new Prisma.Decimal(0), EQUITY: new Prisma.Decimal(0), RESULT: new Prisma.Decimal(0) };
    const rows: Record<string, unknown>[] = [];
    for (const account of accounts) {
      const sum = sums.get(account.id), debitBalance = new Prisma.Decimal(sum?.debit ?? 0).minus(sum?.credit ?? 0);
      if (account.type === "REVENUE" || account.type === "EXPENSE") { totals.RESULT = totals.RESULT.minus(debitBalance); continue; }
      const amount = account.type === "ASSET" ? debitBalance : debitBalance.negated();
      totals[account.type] = totals[account.type].plus(amount);
      if (!amount.isZero()) rows.push({ section: account.type, account: `${account.code} ${account.name}`, amount: amount.toFixed(2) });
    }
    const financing = totals.LIABILITY.plus(totals.EQUITY).plus(totals.RESULT);
    rows.push(...[
      ["Total assets", totals.ASSET], ["Total liabilities", totals.LIABILITY], ["Recorded equity", totals.EQUITY],
      ["Unclosed income less expenses", totals.RESULT], ["Liabilities, equity and unclosed result", financing], ["Difference", totals.ASSET.minus(financing)],
    ].map(([account, amount]) => ({ section: "SUMMARY", account: String(account), amount: (amount as Prisma.Decimal).toFixed(2) })));
    return rows;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
