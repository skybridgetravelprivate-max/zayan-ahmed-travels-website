import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";

const ReportDecimal = Prisma.Decimal.clone({ precision: 50 });

export const consultantActivityBasis = "Posted/reversed revenue and expense activity linked to saved invoice consultant references, grouped by voucher and UTC journal day. Current account classification and matching source/parent/journal branch apply. Consultant name and manual reference are saved snapshots. Unassigned sources and unlinked manual adjustments are excluded. Commission was not captured by this model and is shown as Not recorded; no default percentage, cash collection or provider settlement is inferred.";

export async function consultantActivity(db: PrismaService, q: Record<string, string>) {
  const parse = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "") || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new BadRequestException("Select both valid consultant activity dates");
    return new Date(value + "T00:00:00.000Z");
  };
  const from = parse(q.from), until = parse(q.to); until.setUTCDate(until.getUTCDate() + 1);
  const days = (until.getTime() - from.getTime()) / 86400000;
  if (from.getUTCFullYear() < 1 || until.getUTCFullYear() > 9999 || days < 1 || days > 366) throw new BadRequestException("Select a consultant period of 1–366 UTC days");
  if (q.consultantId && !/^[A-Za-z0-9_-]{1,100}$/.test(q.consultantId)) throw new BadRequestException("Select a valid consultant");
  const rows = await db.$queryRaw<{ date: string; consultant: string; voucher: string; type: string; manualReference: string; buying: string; selling: string; sources: string }[]>(Prisma.sql`
    WITH contexts AS (
      SELECT * FROM "InvoiceContext" WHERE "consultantId" IS NOT NULL AND (${!q.consultantId} OR "consultantId"=${q.consultantId || ""})
    ), sources AS (
      SELECT c.id AS "contextId",c."branchId",t.id,'ticket' AS module,p."voucherNumber" AS voucher FROM contexts c
      JOIN "EntryVoucher" p ON c.kind='TICKET' AND p.id=c."sourceId" AND p."branchId"=c."branchId"
      JOIN "TicketSale" t ON t."entryVoucherId"=p.id AND t."branchId"=c."branchId"
      UNION ALL SELECT c.id,c."branchId",t.id,'transport',p."invoiceNumber" FROM contexts c
      JOIN "TransportInvoice" p ON c.kind='TRANSPORT' AND p.id=c."sourceId" AND p."branchId"=c."branchId"
      JOIN "TransportBooking" t ON t."invoiceId"=p.id AND t."branchId"=c."branchId"
      UNION ALL SELECT c.id,c."branchId",t.id,'reservation',t."bookingNumber" FROM contexts c
      JOIN "HotelBooking" t ON c.kind='HOTEL' AND t.id=c."sourceId" AND t."branchId"=c."branchId"
      UNION ALL SELECT c.id,c."branchId",t.id,'umrah',t."bookingNumber" FROM contexts c
      JOIN "UmrahBooking" t ON c.kind='PACKAGE' AND t.id=c."sourceId" AND t."branchId"=c."branchId"
      UNION ALL SELECT c.id,c."branchId",t.id,CASE WHEN c.kind='VISA' THEN 'visa' ELSE 'service' END,t."invoiceNumber" FROM contexts c
      JOIN "ServiceInvoice" t ON c.kind IN ('GENERAL','VISA') AND t.kind=c.kind AND t.id=c."sourceId" AND t."branchId"=c."branchId"
    )
    SELECT to_char(j.date,'YYYY-MM-DD') AS date,COALESCE(c."consultantName",'Name not recorded') AS consultant,s.voucher,c.kind AS type,
      COALESCE(c."manualVoucherNo",'') AS "manualReference",COUNT(DISTINCT s.id)::text AS sources,
      SUM(CASE WHEN a.type='EXPENSE' THEN l.debit-l.credit ELSE 0 END)::text AS buying,
      SUM(CASE WHEN a.type='REVENUE' THEN l.credit-l.debit ELSE 0 END)::text AS selling
    FROM sources s JOIN contexts c ON c.id=s."contextId"
    JOIN "JournalEntry" j ON j.module=s.module AND j."sourceId"=s.id AND j."branchId"=s."branchId"
    JOIN "JournalLine" l ON l."journalId"=j.id JOIN "ChartOfAccount" a ON a.id=l."accountId"
    WHERE j.status IN ('POSTED','REVERSED') AND a.type IN ('REVENUE','EXPENSE') AND (l.debit<>0 OR l.credit<>0)
      AND j.date>=${q.from + "T00:00:00.000"}::timestamp AND j.date<${until.toISOString().slice(0,19)}::timestamp
    GROUP BY c.id,c."consultantName",c.kind,c."manualVoucherNo",s.voucher,to_char(j.date,'YYYY-MM-DD')
    ORDER BY to_char(j.date,'YYYY-MM-DD'),c."consultantName",s.voucher,c.id LIMIT 50001
  `);
  if (rows.length > 50000) throw new BadRequestException("Consultant report exceeds 50000 rows; narrow the filters");
  return rows.map(row => ({ ...row, buying: new ReportDecimal(row.buying).toFixed(2), selling: new ReportDecimal(row.selling).toFixed(2), profit: new ReportDecimal(row.selling).minus(row.buying).toFixed(2), commission: "Not recorded" }));
}
