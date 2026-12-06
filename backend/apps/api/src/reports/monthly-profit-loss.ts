import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";

export const monthlyProfitLossBasis = "Complete UTC calendar months from posted ledger entries, including reversals and closing journals as recorded. Revenue uses credit minus debit; expenses use debit minus credit. Archived accounts remain included under their current chart classification. No closing entry or adjustment is created.";

export async function monthlyProfitLoss(db: PrismaService, q: Record<string, string>) {
  const parse = (value: string | undefined) => {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new BadRequestException("Select complete calendar months");
    const parsed = new Date(value + "T00:00:00.000Z");
    if (parsed.getUTCFullYear() < 1) throw new BadRequestException("Use calendar years after zero");
    return parsed;
  };
  const from = parse(q.from), to = parse(q.to), until = new Date(to); until.setUTCDate(until.getUTCDate() + 1);
  const months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth() + 1;
  if (from.getUTCDate() !== 1 || until.getUTCDate() !== 1 || until.getUTCFullYear() > 9999 || months < 1 || months > 24) throw new BadRequestException("Select 1–24 complete calendar months within the supported calendar");
  type Row = { month: string; section: string; account: string; amount: string };
  const movements = await db.$queryRaw<Row[]>(Prisma.sql`
    SELECT to_char(j.date,'YYYY-MM') AS month, a.code || ' ' || a.name AS account, a.type::text AS section,
      SUM(CASE WHEN a.type='REVENUE' THEN l.credit-l.debit ELSE l.debit-l.credit END)::text AS amount
    FROM "JournalLine" l JOIN "JournalEntry" j ON j.id=l."journalId" JOIN "ChartOfAccount" a ON a.id=l."accountId"
    WHERE j.status IN ('POSTED','REVERSED') AND a.type IN ('REVENUE','EXPENSE')
      AND j.date >= ${q.from + "T00:00:00.000"}::timestamp AND j.date < ${until.toISOString().slice(0, 19)}::timestamp
    GROUP BY to_char(j.date,'YYYY-MM'), a.id, a.code, a.name, a.type
    ORDER BY month, section, a.code, a.id LIMIT 50001
  `);
  if (movements.length + months * 3 > 50000) throw new BadRequestException("Monthly report exceeds 50000 rows; narrow the range");
  const rows: Row[] = [];
  for (let index = 0; index < months; index++) {
    const day = new Date(from); day.setUTCMonth(day.getUTCMonth() + index);
    const month = day.toISOString().slice(0, 7), detail = movements.filter(row => row.month === month);
    let income = new Prisma.Decimal(0), expense = new Prisma.Decimal(0);
    for (const row of detail) {
      const amount = new Prisma.Decimal(row.amount);
      if (row.section === "REVENUE") income = income.plus(amount); else expense = expense.plus(amount);
      rows.push({ ...row, amount: amount.toFixed(2) });
    }
    for (const [account, amount] of [["Income", income], ["Expenses", expense], ["Net result", income.minus(expense)]] as const) rows.push({ month, section: "SUMMARY", account, amount: amount.toFixed(2) });
  }
  return rows;
}
