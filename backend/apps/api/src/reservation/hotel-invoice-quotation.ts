import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import { GL, type AccountingService, type JournalLineInput } from "../finance/accounting.service";
import { money } from "../finance/money";
import { journalForeignSide } from "../finance/journal-quotation";
import { readForeignLinePricing } from "../../../../packages/config/foreign-pricing.cjs";
import { readHotelNightlyPricing, type HotelNightlyPricing } from "../../../../packages/config/hotel-nightly-pricing.cjs";
import type { hotelInvoiceInput } from "./hotel-invoice-input";

type Row = { hotelId: string; supplierId: string | null; checkIn: string; checkOut: string; nights: number; rooms: number; buyingPerNight: string; sellingPerNight: string; nightlyPricing?: HotelNightlyPricing };
export type HotelInvoiceQuotation = { version: 1; date: string; branchId: string; customerId: string; cost: string; net: string; rows: Row[] };
type Booking = { id: string; branchId: string | null; customerId: string | null; cost: Prisma.Decimal; net: Prisma.Decimal; invoiceForeignPricing?: unknown; cancelledAt?: Date | null };
type Db = Prisma.TransactionClient | PrismaService;
const fail = (): never => { throw new ConflictException("Original hotel invoice quotations require review"); };
export function makeHotelInvoiceQuotation(input: ReturnType<typeof hotelInvoiceInput>, branchId: string): HotelInvoiceQuotation | undefined {
  if (!input.stays.some(row => row.nightlyPricing)) return undefined;
  const rows = input.stays.map(row => ({ hotelId: row.hotelId, supplierId: row.supplierId ?? null, checkIn: row.checkIn, checkOut: row.checkOut, nights: row.nights, rooms: row.rooms, buyingPerNight: row.buyingPerNight, sellingPerNight: row.sellingPerNight, ...(row.nightlyPricing ? { nightlyPricing: row.nightlyPricing } : {}) }));
  const totals = rows.reduce((sum, row) => ({ cost: sum.cost.plus(row.nightlyPricing?.quotation.buying.baseAmount ?? money(row.buyingPerNight).times(row.nights).times(row.rooms)), net: sum.net.plus(row.nightlyPricing?.quotation.selling.baseAmount ?? money(row.sellingPerNight).times(row.nights).times(row.rooms)) }), { cost: new Prisma.Decimal(0), net: new Prisma.Decimal(0) });
  return { version: 1, date: input.date, branchId, customerId: input.customerId, cost: totals.cost.toFixed(2), net: totals.net.toFixed(2), rows };
}
export function readHotelInvoiceQuotation(booking: Booking): HotelInvoiceQuotation | null {
  if (booking.invoiceForeignPricing == null) return null;
  try {
    const value = booking.invoiceForeignPricing as HotelInvoiceQuotation;
    if (value.version !== 1 || value.branchId !== booking.branchId || value.customerId !== booking.customerId || !/^\d{4}-\d{2}-\d{2}$/.test(value.date) || new Date(value.date).toISOString().slice(0,10) !== value.date || !Array.isArray(value.rows) || !value.rows.length || value.rows.length > 20) return fail();
    let cost = new Prisma.Decimal(0), net = new Prisma.Decimal(0), rooms = 0, quoted = false;
    for (const row of value.rows) {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(row.hotelId) || (row.supplierId !== null && !/^[A-Za-z0-9_-]{1,100}$/.test(row.supplierId)) || !Number.isInteger(row.nights) || row.nights < 1 || row.nights > 366 || !Number.isInteger(row.rooms) || row.rooms < 1 || row.rooms > 20) return fail();
      if (![row.checkIn, row.checkOut].every(day => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(day).toISOString().slice(0,10) === day) || new Date(row.checkOut).getTime() - new Date(row.checkIn).getTime() !== row.nights * 86400000) return fail();
      rooms += row.rooms;
      if (row.nightlyPricing) {
        const quote = readHotelNightlyPricing(row.nightlyPricing, row.nights, row.rooms); quoted = true;
        if (quote.nightly.buying.amount !== row.buyingPerNight || quote.nightly.selling.amount !== row.sellingPerNight) return fail();
        cost = cost.plus(quote.quotation.buying.baseAmount); net = net.plus(quote.quotation.selling.baseAmount);
      } else { cost = cost.plus(money(row.buyingPerNight).times(row.nights).times(row.rooms)); net = net.plus(money(row.sellingPerNight).times(row.nights).times(row.rooms)); }
      if (money(row.buyingPerNight).greaterThan(0) && !row.supplierId) return fail();
    }
    if (!quoted || rooms > 100 || cost.toFixed(2) !== value.cost || net.toFixed(2) !== value.net || !cost.equals(booking.cost) || !net.equals(booking.net)) return fail();
    return value;
  } catch { return fail(); }
}
async function financialLines(db: Db, snapshot: HotelInvoiceQuotation) {
  const cache = new Map<string, string>();
  const account = async (code: string) => { let id = cache.get(code); if (!id) { const row = await db.chartOfAccount.findUnique({ where: { code }, select: { id: true } }); if (!row) return fail(); id = row.id; cache.set(code, id); } return id; };
  const sale: JournalLineInput[] = [], cost: JournalLineInput[] = [];
  for (const row of snapshot.rows) {
    const q = row.nightlyPricing?.quotation;
    const buying = q ? money(q.buying.baseAmount) : money(row.buyingPerNight).times(row.nights).times(row.rooms), selling = q ? money(q.selling.baseAmount) : money(row.sellingPerNight).times(row.nights).times(row.rooms);
    if (selling.greaterThan(0)) { const meta = q ? { foreignPricing: journalForeignSide(q.selling) } : {}; sale.push({ accountId: await account(GL.AR), debit: selling, credit: 0, partyType: "customer", partyId: snapshot.customerId, ...meta }, { accountId: await account(GL.HOTEL), debit: 0, credit: selling, ...meta }); }
    if (buying.greaterThan(0)) { const meta = q ? { foreignPricing: journalForeignSide(q.buying) } : {}; cost.push({ accountId: await account(GL.COGS), debit: buying, credit: 0, ...meta }, { accountId: await account(GL.AP), debit: 0, credit: buying, partyType: "supplier", partyId: row.supplierId!, ...meta }); }
  }
  return { sale, cost };
}
export async function postHotelQuotationJournals(db: Prisma.TransactionClient, accounting: AccountingService, userId: string, booking: Booking, snapshot: HotelInvoiceQuotation) {
  readHotelInvoiceQuotation({ ...booking, invoiceForeignPricing: snapshot });
  const lines = await financialLines(db, snapshot), base = { db, userId, module: "reservation", sourceId: booking.id, branchId: snapshot.branchId, date: new Date(snapshot.date + "T00:00:00.000Z") };
  if (lines.sale.length) await accounting.postJournal({ ...base, kind: "SALE", memo: "Hotel invoice sale", lines: lines.sale });
  if (lines.cost.length) await accounting.postJournal({ ...base, kind: "COST", memo: "Hotel invoice cost", lines: lines.cost });
}
export async function assertHotelInvoiceQuotation(db: Db, booking: Booking) {
  const snapshot = readHotelInvoiceQuotation(booking); if (!snapshot) return null;
  try {
    const expected = await financialLines(db, snapshot);
    const journals = await db.journalEntry.findMany({ where: { module: "reservation", sourceId: booking.id, kind: { in: ["SALE", "COST"] } }, include: { lines: true } });
    const shape = (rows: Pick<JournalLineInput, "accountId" | "debit" | "credit" | "partyType" | "partyId" | "foreignPricing">[]) => rows.map(row => JSON.stringify({ account: row.accountId, debit: money(row.debit ?? 0).toFixed(2), credit: money(row.credit ?? 0).toFixed(2), partyType: row.partyType ?? null, partyId: row.partyId ?? null, quote: readForeignLinePricing(row.foreignPricing) })).sort();
    if (journals.length !== Number(!!expected.sale.length) + Number(!!expected.cost.length)) return fail();
    for (const journal of journals) if (journal.status !== "POSTED" || journal.branchId !== snapshot.branchId || journal.date.toISOString() !== snapshot.date + "T00:00:00.000Z" || JSON.stringify(shape(journal.lines.map(row => ({ ...row, partyType: row.partyType ?? undefined, partyId: row.partyId ?? undefined, foreignPricing: row.foreignPricing == null ? undefined : row.foreignPricing as Prisma.InputJsonValue })))) !== JSON.stringify(shape(journal.kind === "SALE" ? expected.sale : expected.cost))) return fail();
    const offsets = await db.journalEntry.findMany({ where: { module: "reservation", sourceId: booking.id, kind: "CANCELLATION" }, include: { lines: true } });
    if (!booking.cancelledAt && offsets.length) return fail();
    if (booking.cancelledAt) {
      const date = new Date(Math.max(booking.cancelledAt.getTime(), new Date(snapshot.date).getTime())).toISOString();
      if (offsets.length !== journals.length || offsets.some(row => row.status !== "POSTED" || row.branchId !== snapshot.branchId || row.date.toISOString() !== date)) return fail();
      const actual = offsets.flatMap(row => row.lines.map(line => ({ ...line, partyType: line.partyType ?? undefined, partyId: line.partyId ?? undefined, foreignPricing: line.foreignPricing == null ? undefined : line.foreignPricing as Prisma.InputJsonValue })));
      const reversed = [...expected.sale, ...expected.cost].map(line => ({ ...line, debit: line.credit, credit: line.debit }));
      if (JSON.stringify(shape(actual)) !== JSON.stringify(shape(reversed))) return fail();
    }
    return snapshot;
  } catch { return fail(); }
}
