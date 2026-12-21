import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";

export const customerInvoicesBasis = "Linked customer invoices whose first posted sale falls in the selected UTC period. Gross receivable debits and allocated credits include posted/reversed journals through the selected end day. Credits can include receipts, refunds or reversals; they are not necessarily cash received. Unallocated customer credits, drafts and missing source invoices are excluded. Current source ownership and receivable-account hierarchy apply. This read-only statement does not create another invoice or allocate a payment.";

export const recoveryReportBasis = "Positive outstanding balances of linked invoices whose first posted sale falls in the selected UTC period, as of the end day. Age is days since that first sale, not contractual overdue days. Posted/reversed allocated credits include receipts, refunds and reversals and are not necessarily cash received. Unallocated credits, missing sources and invoices first sold before the selected period are excluded. No payment allocation or collection occurs.";

export async function customerInvoices(db: PrismaService, q: Record<string, string>, recovery = false) {
  if ((!recovery || q.partyId) && !/^[A-Za-z0-9_-]{1,80}$/.test(q.partyId || "")) throw new BadRequestException("Select a customer for the combined invoice statement");
  const parse = (value?: string) => {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value) throw new BadRequestException("Select both valid invoice statement dates");
    return new Date(value + "T00:00:00.000Z");
  };
  const from = parse(q.from), to = parse(q.to), until = new Date(to); until.setUTCDate(until.getUTCDate() + 1);
  const days = (until.getTime() - from.getTime()) / 86400000;
  if (from.getUTCFullYear() < 1 || until.getUTCFullYear() > 9999 || days < 1 || days > 366) throw new BadRequestException("Select an invoice statement period of 1–366 UTC days");
  return db.$transaction(async tx => {
    const customer = await tx.customer.findUnique({ where: { id: q.partyId || "" }, select: { fullName: true, customerNumber: true } });
    if (!customer && (!recovery || q.partyId)) throw new NotFoundException("Statement customer unavailable");
    const settings = await tx.companySettings.findFirst({ select: { currencyCode: true } });
    const rows = await tx.$queryRaw<{ invoice: string; service: string; saleDate: string; debit: string; credit: string; customer: string; customerNumber: string }[]>(Prisma.sql`
      WITH RECURSIVE receivables AS (
        SELECT id FROM "ChartOfAccount" WHERE code='1300'
        UNION SELECT c.id FROM "ChartOfAccount" c JOIN receivables p ON c."parentId"=p.id
      ), sources AS (
        SELECT id,"customerId",'ticket' AS module,COALESCE("ticketNumber",'Unnumbered ticket') AS number,'Ticket' AS service FROM "TicketSale" WHERE (${recovery && !q.partyId} OR "customerId"=${q.partyId || ""})
        UNION ALL SELECT id,"customerId",'reservation',"bookingNumber",'Hotel' FROM "HotelBooking" WHERE (${recovery && !q.partyId} OR "customerId"=${q.partyId || ""})
        UNION ALL SELECT id,"customerId",'transport',"bookingNumber",'Transport' FROM "TransportBooking" WHERE (${recovery && !q.partyId} OR "customerId"=${q.partyId || ""})
        UNION ALL SELECT id,"customerId",'umrah',"bookingNumber",'Package' FROM "UmrahBooking" WHERE (${recovery && !q.partyId} OR "customerId"=${q.partyId || ""})
        UNION ALL SELECT id,"customerId",CASE WHEN kind='VISA' THEN 'visa' ELSE 'service' END,"invoiceNumber",CASE WHEN kind='VISA' THEN 'Visa' ELSE 'General' END FROM "ServiceInvoice" WHERE (${recovery && !q.partyId} OR "customerId"=${q.partyId || ""})
      ), journal_sources AS (
        SELECT s.id,s.module,j.id AS journal_id FROM sources s JOIN "JournalEntry" j ON j.module=s.module AND j."sourceId"=s.id
        UNION
        SELECT s.id,s.module,r."journalId" FROM sources s JOIN "Receipt" r ON r."customerId"=s."customerId" AND r."journalId" IS NOT NULL AND
          CASE s.module WHEN 'ticket' THEN r."ticketSaleId" WHEN 'reservation' THEN r."hotelBookingId" WHEN 'transport' THEN r."transportBookingId" WHEN 'umrah' THEN r."bookingId" ELSE r."serviceInvoiceId" END=s.id
      )
      SELECT c."fullName" AS customer,c."customerNumber",s.number AS invoice,s.service,to_char(MIN(j.date) FILTER (WHERE j.kind='SALE'),'YYYY-MM-DD') AS "saleDate",
        SUM(l.debit)::text AS debit,SUM(l.credit)::text AS credit
      FROM sources s JOIN "Customer" c ON c.id=s."customerId" JOIN journal_sources linked ON linked.id=s.id AND linked.module=s.module JOIN "JournalEntry" j ON j.id=linked.journal_id
      JOIN "JournalLine" l ON l."journalId"=j.id JOIN receivables a ON a.id=l."accountId"
      WHERE j.status IN ('POSTED','REVERSED') AND l."partyType"='customer' AND l."partyId"=s."customerId"
        AND j.date < ${until.toISOString().slice(0,19)}::timestamp
      GROUP BY s.module,s.id,s.number,s.service,c."fullName",c."customerNumber"
      HAVING MIN(j.date) FILTER (WHERE j.kind='SALE') >= ${q.from + "T00:00:00.000"}::timestamp
        AND MIN(j.date) FILTER (WHERE j.kind='SALE') < ${until.toISOString().slice(0,19)}::timestamp
      ORDER BY MIN(j.date) FILTER (WHERE j.kind='SALE'),s.service,s.number,s.id LIMIT 5001
    `);
    if (rows.length > 5000) throw new BadRequestException("Combined invoice statement exceeds 5000 sources; narrow the dates");
    const result = rows.map(row => ({ currency: settings?.currencyCode ?? "PKR", ...row, debit: new Prisma.Decimal(row.debit).toFixed(2), credit: new Prisma.Decimal(row.credit).toFixed(2), balance: new Prisma.Decimal(row.debit).minus(row.credit).toFixed(2) }));
    if (!recovery) return result;
    return result.filter(row => new Prisma.Decimal(row.balance).greaterThan(0)).map(row => {
      const daysPending = Math.floor((to.getTime() - Date.parse(row.saleDate + "T00:00:00.000Z")) / 86400000);
      return { ...row, daysPending, ageBand: daysPending <= 30 ? "0–30" : daysPending <= 60 ? "31–60" : daysPending <= 90 ? "61–90" : "91+" };
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
