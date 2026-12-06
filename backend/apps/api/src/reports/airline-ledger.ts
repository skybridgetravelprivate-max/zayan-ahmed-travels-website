import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";

export const airlineLedgerBasis = "Ticket-linked posted ledger activity by UTC posting date, including reversals/refunds and archived airlines/accounts. Airline assignment and account classification are current. Counts are distinct tickets with income/expense activity in the window, not tickets issued, flights or passengers. Income is credit minus debit; expense is debit minus credit. This is not BSP/provider settlement or a cash-receipt report.";

export async function airlineLedger(db: PrismaService, q: Record<string, string>) {
  const parse = (value: string | undefined) => {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new BadRequestException("Select both valid airline report dates");
    return new Date(value + "T00:00:00.000Z");
  };
  const from = parse(q.from), to = parse(q.to), until = new Date(to); until.setUTCDate(until.getUTCDate() + 1);
  const days = (until.getTime() - from.getTime()) / 86400000;
  if (from.getUTCFullYear() < 1 || until.getUTCFullYear() > 9999 || days < 1 || days > 366) throw new BadRequestException("Select an airline activity window of 1–366 UTC days");
  const rows = await db.$queryRaw<{ airlineCode: string; airline: string; ticketsWithActivity: string; income: string; expense: string }[]>(Prisma.sql`
    SELECT COALESCE(a.code,'-') AS "airlineCode", COALESCE(a.name,'Unassigned airline') AS airline,
      COUNT(DISTINCT t.id)::text AS "ticketsWithActivity",
      SUM(CASE WHEN c.type='REVENUE' THEN l.credit-l.debit ELSE 0 END)::text AS income,
      SUM(CASE WHEN c.type='EXPENSE' THEN l.debit-l.credit ELSE 0 END)::text AS expense
    FROM "JournalLine" l JOIN "JournalEntry" j ON j.id=l."journalId"
    JOIN "TicketSale" t ON t.id=j."sourceId" AND j.module='ticket'
    LEFT JOIN "Airline" a ON a.id=t."airlineId"
    JOIN "ChartOfAccount" c ON c.id=l."accountId"
    WHERE j.status IN ('POSTED','REVERSED') AND c.type IN ('REVENUE','EXPENSE') AND (l.debit<>0 OR l.credit<>0)
      AND j.date >= ${q.from + "T00:00:00.000"}::timestamp AND j.date < ${until.toISOString().slice(0,19)}::timestamp
    GROUP BY a.id,a.code,a.name ORDER BY a.name NULLS LAST,a.code,a.id LIMIT 50001
  `);
  if (rows.length > 50000) throw new BadRequestException("Airline report exceeds 50000 groups; narrow the dates");
  return rows.map(row => ({ ...row, income: new Prisma.Decimal(row.income).toFixed(2), expense: new Prisma.Decimal(row.expense).toFixed(2), netResult: new Prisma.Decimal(row.income).minus(row.expense).toFixed(2) }));
}
