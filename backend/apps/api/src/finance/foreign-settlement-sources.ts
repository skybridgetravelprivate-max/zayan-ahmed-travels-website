import { ConflictException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { AuthUser } from "../auth/auth.types";
import type { PrismaService } from "../common/prisma.service";
import { GL } from "./accounting.service";
import { ReceiptOperations, type ReceiptSource } from "./receipt-operations";
import { money } from "./money";
import { journalForeignSide } from "./journal-quotation";
import { readForeignPricing, readForeignLinePricing, type ForeignLineSnapshot } from "../../../../packages/config/foreign-pricing.cjs";
import { readTicketPricing } from "../../../../packages/config/ticket-pricing.cjs";
import { storedPackageFinancials } from "../umrah/stored-package-voucher";
import { assertHotelInvoiceQuotation } from "../reservation/hotel-invoice-quotation";
import { readVisaLineQuotations } from "./visa-line-quotations";
import { readTransportQuotation } from "../workflows/transport-quotation";
import { transportInvoiceDetails } from "../workflows/transport-invoices";

export const foreignOriginalInclude = { journal: true, account: { select: { code: true, type: true } }, foreignSettlementAllocation: { select: { id: true } } } as const;
export type ForeignOriginalLine = Prisma.JournalLineGetPayload<{ include: typeof foreignOriginalInclude }>;
export const foreignSaleModules = ["umrah", "ticket", "tickets", "reservation", "hotel", "transport", "service", "visa"];
const modules: Record<string, { field: ReceiptSource; table: string; revenue: string }> = {
  umrah: { field: "bookingId", table: "UmrahBooking", revenue: GL.UMRAH },
  ticket: { field: "ticketSaleId", table: "TicketSale", revenue: GL.TICKET }, tickets: { field: "ticketSaleId", table: "TicketSale", revenue: GL.TICKET },
  reservation: { field: "hotelBookingId", table: "HotelBooking", revenue: GL.HOTEL }, hotel: { field: "hotelBookingId", table: "HotelBooking", revenue: GL.HOTEL },
  transport: { field: "transportBookingId", table: "TransportBooking", revenue: GL.TRANSPORT },
  service: { field: "serviceInvoiceId", table: "ServiceInvoice", revenue: GL.SERVICE }, visa: { field: "serviceInvoiceId", table: "ServiceInvoice", revenue: GL.VISA },
};
const fail = (): never => { throw new ConflictException("Original foreign invoice pricing requires review"); };
export function foreignSourceIdentity(line: ForeignOriginalLine) {
  const identity = modules[line.journal.module || ""];
  if (!identity || !line.journal.sourceId) return fail();
  return { ...identity, id: line.journal.sourceId, key: `${identity.field}:${line.journal.sourceId}` };
}
export async function lockForeignSettlementSources(tx: Prisma.TransactionClient, lines: ForeignOriginalLine[]) {
  const sources = [...new Map(lines.map(line => { const source = foreignSourceIdentity(line); return [source.key, source] as const; })).values()].sort((a,b) => a.key.localeCompare(b.key));
  // Match receipt-batch source ordering and acquire all parent locks before customer scope locks.
  for (const source of sources) await tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(`"${source.table}"`)} WHERE id=${source.id} FOR UPDATE`);
}

type Expected = { amount: Prisma.Decimal; quotation: ForeignLineSnapshot | null };
export async function readForeignSettlementSource(tx: Prisma.TransactionClient, receipts: ReceiptOperations, user: AuthUser, line: ForeignOriginalLine, partial = false) {
  const identity = foreignSourceIdentity(line), source = await receipts.foreignSourceInTransaction(tx, identity.field, identity.id, user, partial);
  const expected: Expected[] = [];
  let reference: string, date: string | undefined;
  const add = (amount: string | Prisma.Decimal, quotation?: ReturnType<typeof readForeignPricing>) => {
    const value = money(amount); if (value.greaterThan(0)) expected.push({ amount: value, quotation: quotation ? journalForeignSide(quotation.selling)! : null });
  };
  if (identity.field === "ticketSaleId") {
    const row = await tx.ticketSale.findUniqueOrThrow({ where: { id: source.id } }), q = readForeignPricing(row.foreignPricing), detailed = readTicketPricing(row.ticketPricing);
    if (!q || q.selling.baseAmount !== row.net.toFixed(2) || q.buying.baseAmount !== row.cost.toFixed(2) || (detailed && (detailed.selling !== q.selling.amount || detailed.buying !== q.buying.amount))) return fail();
    reference = row.ticketNumber || row.id; add(row.net, q);
  } else if (identity.field === "bookingId") {
    const row = await tx.umrahBooking.findUniqueOrThrow({ where: { id: source.id } }), snapshot = storedPackageFinancials(row.packageComponents);
    if (!snapshot || !snapshot.net.equals(row.net) || !snapshot.cost.equals(row.cost) || !snapshot.components.some(row => row.foreignPricing)) return fail();
    reference = row.bookingNumber; date = snapshot.date;
    for (const component of snapshot.components) if (component.foreignPricing) for (let n=0;n<component.qty;n++) add(component.selling, component.foreignPricing); else add(component.net);
  } else if (identity.field === "hotelBookingId") {
    const row = await tx.hotelBooking.findUniqueOrThrow({ where: { id: source.id } }), snapshot = await assertHotelInvoiceQuotation(tx, row);
    if (!snapshot) return fail();
    reference = row.bookingNumber; date = snapshot.date;
    for (const stay of snapshot.rows) add(stay.nightlyPricing ? stay.nightlyPricing.quotation.selling.baseAmount : money(stay.sellingPerNight).times(stay.nights).times(stay.rooms), stay.nightlyPricing?.quotation);
  } else if (identity.field === "transportBookingId") {
    const row = await tx.transportBooking.findUniqueOrThrow({ where: { id: source.id } }), q = readTransportQuotation(row);
    if (!q || !row.invoiceId) return fail();
    await transportInvoiceDetails(tx as PrismaService, user, row.invoiceId);
    reference = row.bookingNumber; add(row.sellingPrice, q);
  } else if (identity.field === "serviceInvoiceId") {
    const row = await tx.serviceInvoice.findUniqueOrThrow({ where: { id: source.id }, include: { lines: true } });
    reference = row.invoiceNumber; date = row.date.toISOString().slice(0,10);
    if (row.kind === "VISA") {
      const quotes = readVisaLineQuotations(row);
      if (![...quotes.values()].some(Boolean) || line.journal.module !== "visa") return fail();
      for (const item of row.lines) add(item.amount, quotes.get(item.id));
    } else {
      const q = readForeignPricing(row.foreignPricing);
      if (row.kind !== "GENERAL" || !q || q.selling.baseAmount !== row.net.toFixed(2) || q.buying.baseAmount !== row.cost.toFixed(2) || line.journal.module !== "service") return fail();
      add(row.net, q);
    }
  } else return fail();
  const revenue = await tx.chartOfAccount.findUnique({ where: { code: identity.revenue }, select: { id: true } });
  if (!revenue) return fail();
  const sales = await tx.journalEntry.findMany({ where: { sourceId: source.id, module: { in: foreignSaleModules.filter(module => modules[module].field === identity.field) }, kind: "SALE" }, include: { lines: true } });
  if (sales.length !== 1 || sales[0].status !== "POSTED" || sales[0].id !== line.journalId || sales[0].branchId !== source.branchId || (date && sales[0].date.toISOString() !== date + "T00:00:00.000Z")) return fail();
  const shape = (rows: { accountId: string; debit: Prisma.Decimal; credit: Prisma.Decimal; partyType?: string | null; partyId?: string | null; foreignPricing?: unknown }[]) => rows.map(row => JSON.stringify({ accountId: row.accountId, debit: row.debit.toFixed(2), credit: row.credit.toFixed(2), partyType: row.partyType || null, partyId: row.partyId || null, quotation: readForeignLinePricing(row.foreignPricing) })).sort();
  const anticipated = expected.flatMap(row => [
    { accountId: line.accountId, debit: row.amount, credit: new Prisma.Decimal(0), partyType: "customer", partyId: source.customerId, foreignPricing: row.quotation },
    { accountId: revenue.id, debit: new Prisma.Decimal(0), credit: row.amount, partyType: null, partyId: null, foreignPricing: row.quotation },
  ]);
  if (!expected.reduce((sum,row) => sum.plus(row.amount), new Prisma.Decimal(0)).equals(source.net) || line.account.code !== GL.AR || JSON.stringify(shape(sales[0].lines)) !== JSON.stringify(shape(anticipated))) return fail();
  return { ...source, ...identity, reference, date: sales[0].date.toISOString() };
}

export function foreignLineReviewToken(line: ForeignOriginalLine, source: Awaited<ReturnType<typeof readForeignSettlementSource>>) {
  return createHash("sha256").update(JSON.stringify({ lineId: line.id, journalId: line.journalId, source: source.key, branchId: source.branchId, customerId: source.customerId, net: source.net.toFixed(2), paid: source.paid.toFixed(2), date: source.date, quotation: readForeignLinePricing(line.foreignPricing) })).digest("hex");
}
