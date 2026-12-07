import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";

export const voucherActivityBasis = "Posted and reversed journals by UTC accounting date, including manual and service vouchers. Each row is one journal, not one booking or cash receipt. Reversal journals remain separate. Drafts are excluded. Debit and credit are gross ledger movements, not sales.";

export async function voucherActivity(db: PrismaService, q: Record<string, string>) {
  const parse = (value: string | undefined) => {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new BadRequestException("Select both valid voucher activity dates");
    return new Date(value + "T00:00:00.000Z");
  };
  const from = parse(q.from), to = parse(q.to), until = new Date(to);
  until.setUTCDate(until.getUTCDate() + 1);
  const days = (until.getTime() - from.getTime()) / 86400000;
  if (from.getUTCFullYear() < 1 || until.getUTCFullYear() > 9999 || days < 1 || days > 366) throw new BadRequestException("Select a voucher activity window of 1–366 UTC days");
  const rows = await db.$queryRaw<{
    voucher: string; date: string; kind: string; module: string; status: string;
    memo: string; lines: string; debit: string; credit: string;
  }[]>(Prisma.sql`
    SELECT j."entryNumber" AS voucher, to_char(j.date,'YYYY-MM-DD') AS date,
      j.kind, COALESCE(j.module,'Manual') AS module, j.status::text AS status,
      COALESCE(j.memo,'') AS memo, COUNT(l.id)::text AS lines,
      COALESCE(SUM(l.debit),0)::text AS debit, COALESCE(SUM(l.credit),0)::text AS credit
    FROM "JournalEntry" j LEFT JOIN "JournalLine" l ON l."journalId"=j.id
    WHERE j.status IN ('POSTED','REVERSED')
      AND j.date >= ${q.from + "T00:00:00.000"}::timestamp
      AND j.date < ${until.toISOString().slice(0,19)}::timestamp
    GROUP BY j.id ORDER BY j.date,j."entryNumber",j.id LIMIT 50001
  `);
  if (rows.length > 50000) throw new BadRequestException("Voucher activity exceeds 50000 journals; narrow the dates");
  return rows.map(row => ({ ...row, debit: new Prisma.Decimal(row.debit).toFixed(2), credit: new Prisma.Decimal(row.credit).toFixed(2), difference: new Prisma.Decimal(row.debit).minus(row.credit).toFixed(2) }));
}
