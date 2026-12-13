import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import { ticketGds } from "../../../../packages/config/ticket-route-details.cjs";

export const ticketSalesBasis = "Recorded ticket source amounts in the stored ticket currency, selected by first posted/reversed SALE journal date (UTC). GDS is manually recorded route metadata; missing historical providers remain Not recorded. Current ticket status is shown, including refunded tickets. These are ticket source sale/buying amounts, not net ledger activity, BSP settlement, supplier confirmation or cash collections. Drafts and tickets without a posted sale are excluded.";

export async function ticketSales(db: PrismaService, q: Record<string, string>) {
  const date = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "") || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new BadRequestException("Select both valid ticket sale dates");
    return new Date(value + "T00:00:00.000Z");
  };
  const from = date(q.from), end = date(q.to), until = new Date(end); until.setUTCDate(until.getUTCDate() + 1);
  const days = (until.getTime() - from.getTime()) / 86400000;
  if (from.getUTCFullYear() < 1 || until.getUTCFullYear() > 9999 || days < 1 || days > 366) throw new BadRequestException("Select a ticket sale period of 1–366 UTC days");
  if (q.gds && !ticketGds.includes(q.gds) && q.gds !== "NOT_RECORDED") throw new BadRequestException("Select a supported GDS filter");
  const rows = await db.$queryRaw<{ voucher: string; saleDate: string; passenger: string; pnr: string; ticket: string; airline: string; sector: string; departure: string | null; gds: string; supplier: string; buying: string; selling: string; status: string; currency: string }[]>(Prisma.sql`
    WITH first_sales AS (
      SELECT "sourceId",MIN(date) AS date FROM "JournalEntry"
      WHERE module='ticket' AND kind='SALE' AND status IN ('POSTED','REVERSED') GROUP BY "sourceId"
    ), ticket_sources AS (
      SELECT t.*,CASE WHEN t.sectors->>'version'='2' AND t.sectors->>'gds' IN (${Prisma.join([...ticketGds])}) THEN t.sectors->>'gds' ELSE 'NOT_RECORDED' END AS provider
      FROM "TicketSale" t
    )
    SELECT COALESCE(v."voucherNumber",'Single ticket') AS voucher,to_char(j.date,'YYYY-MM-DD') AS "saleDate",
      COALESCE(p."fullName",'Not recorded') AS passenger,COALESCE(pnr.pnr,'Not recorded') AS pnr,
      COALESCE(t."ticketNumber",'Unnumbered ticket') AS ticket,COALESCE(a.name,'Not recorded') AS airline,
      COALESCE(t.sector,'Not recorded') AS sector,to_char(t."departureAt",'YYYY-MM-DD HH24:MI:SS') AS departure,
      CASE WHEN t.provider='NOT_RECORDED' THEN 'Not recorded' ELSE t.provider END AS gds,
      COALESCE(s.name,'Not recorded') AS supplier,t.cost::text AS buying,t.net::text AS selling,t.status,t.currency
    FROM ticket_sources t JOIN first_sales j ON j."sourceId"=t.id
    LEFT JOIN "EntryVoucher" v ON v.id=t."entryVoucherId" LEFT JOIN "Passenger" p ON p.id=t."passengerId"
    LEFT JOIN "PnrRecord" pnr ON pnr.id=t."pnrId" LEFT JOIN "Airline" a ON a.id=t."airlineId"
    LEFT JOIN "Supplier" s ON s.id=t."supplierId"
    WHERE j.date>=${q.from + "T00:00:00.000"}::timestamp AND j.date<${until.toISOString().slice(0,19)}::timestamp
      AND (${!q.gds} OR t.provider=${q.gds || ""})
    ORDER BY j.date,t.id LIMIT 50001
  `);
  if (rows.length > 50000) throw new BadRequestException("Ticket report exceeds 50000 rows; narrow the dates");
  return rows.map(row => ({ ...row, buying: new Prisma.Decimal(row.buying).toFixed(2), selling: new Prisma.Decimal(row.selling).toFixed(2), profit: new Prisma.Decimal(row.selling).minus(row.buying).toFixed(2) }));
}
