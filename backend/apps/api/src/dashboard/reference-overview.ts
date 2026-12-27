import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import type { AuthUser } from "../auth/auth.types";
import { financialSummary } from "./financial-summary";

/** Read-only dashboard layout data; posted PKR is never confused with source invoice gross sales. */
export async function referenceOverview(db: PrismaService, now = new Date()) {
  const summary = await financialSummary(db, { preset: "today" }, now);
  const period = { gte: new Date(summary.basis.from), lt: new Date(summary.basis.asOfExclusive) };
  const posted = { status: { in: ["POSTED", "REVERSED"] as ("POSTED" | "REVERSED")[] } };
  const [accounts, sales, cash, activity] = await Promise.all([
    db.chartOfAccount.findMany({ where: { type: "REVENUE" }, select: { id: true, code: true } }),
    db.journalLine.groupBy({ by: ["accountId"], where: { account: { type: "REVENUE" }, journal: { ...posted, date: period } }, _sum: { debit: true, credit: true } }),
    db.journalLine.aggregate({ where: { account: { code: "1100" }, journal: { ...posted, date: period } }, _sum: { debit: true, credit: true } }),
    db.journalEntry.findMany({ where: { ...posted, date: period }, select: { id: true, entryNumber: true, date: true }, orderBy: [{ date: "desc" }, { id: "desc" }], take: 5 }),
  ]);
  const byId = new Map(accounts.map(a => [a.id, a.code]));
  const activitySums = activity.length ? await db.journalLine.groupBy({ by: ["journalId"], where: { journalId: { in: activity.map(j => j.id) } }, _sum: { debit: true, credit: true } }) : [];
  const activityTotals = new Map(activitySums.map(row => [row.journalId, row._sum]));
  const keys: Record<string, string> = { "4100": "packages", "4200": "ticket", "4300": "hotel", "4400": "transport", "4500": "visa", "4600": "others" };
  const subtotals: Record<string, Prisma.Decimal> = Object.fromEntries(["hotel", "visa", "transport", "ticket", "packages", "others"].map(key => [key, new Prisma.Decimal(0)]));
  for (const sale of sales) { const key = keys[byId.get(sale.accountId) || ""] || "others"; subtotals[key] = subtotals[key].plus(sale._sum.credit ?? 0).minus(sale._sum.debit ?? 0); }
  const from = new Date(now.toISOString().slice(0, 10) + "T00:00:00Z"), to = new Date(from.getTime() + 7 * 86400000);
  const hotelWhere: Prisma.HotelBookingWhereInput = { cancelledAt: null, type: { not: "CANCELLED" } };
  const [flights, checkIns, checkOuts] = await Promise.all([
    db.ticketSale.findMany({ where: { status: "ISSUED", departureAt: { gte: from, lt: to } }, select: { id: true, ticketNumber: true, departureAt: true, sector: true }, orderBy: [{ departureAt: "asc" }, { id: "asc" }], take: 5 }),
    db.hotelBooking.findMany({ where: { ...hotelWhere, checkIn: { gte: from, lt: to } }, select: { id: true, bookingNumber: true, checkIn: true, hotel: { select: { name: true } } }, orderBy: [{ checkIn: "asc" }, { id: "asc" }], take: 5 }),
    db.hotelBooking.findMany({ where: { ...hotelWhere, checkOut: { gte: from, lt: to } }, select: { id: true, bookingNumber: true, checkOut: true, hotel: { select: { name: true } } }, orderBy: [{ checkOut: "asc" }, { id: "asc" }], take: 5 }),
  ]);
  return { ...summary, postedSalesByService: Object.fromEntries(Object.entries(subtotals).map(([key, value]) => [key, value.toFixed(2)])), cashMovement: { receipts: new Prisma.Decimal(cash._sum.debit ?? 0).toFixed(2), payments: new Prisma.Decimal(cash._sum.credit ?? 0).toFixed(2) },
    previewBasis: "Up to five rows per list. Journals use today's company-calendar posted entries including reversals. Scheduled services cover today and the next six UTC dates; cancelled bookings are excluded.",
    previewFromUTC: from.toISOString().slice(0, 10), previewToUTC: new Date(to.getTime() - 1).toISOString().slice(0, 10),
    previews: {
      activity: activity.map(j => ({ reference: j.entryNumber, date: j.date.toISOString(), debit: new Prisma.Decimal(activityTotals.get(j.id)?.debit ?? 0).toFixed(2), credit: new Prisma.Decimal(activityTotals.get(j.id)?.credit ?? 0).toFixed(2), href: `/admin/manage/journals?record=${encodeURIComponent(j.id)}` })),
      flights: flights.map(t => ({ reference: t.ticketNumber || "Unnumbered ticket", date: t.departureAt!.toISOString(), travel: t.sector || "Not recorded", href: `/admin/manage/tickets?record=${encodeURIComponent(t.id)}` })),
      checkIns: checkIns.map(b => ({ reference: b.bookingNumber, date: b.checkIn.toISOString(), hotel: b.hotel.name, pax: "Not recorded", href: `/admin/manage/hotel-bookings?record=${encodeURIComponent(b.id)}` })),
      checkOuts: checkOuts.map(b => ({ reference: b.bookingNumber, date: b.checkOut.toISOString(), hotel: b.hotel.name, pax: "Not recorded", href: `/admin/manage/hotel-bookings?record=${encodeURIComponent(b.id)}` })),
    },
  };
}

export async function dashboardLookup(db: PrismaService, user: AuthUser, q: { kind?: string; q?: string }) {
  if (!user.isSuperAdmin) throw new ForbiddenException("Global dashboard lookup requires Super Admin access");
  if (!q.kind || !["account", "voucher", "ticket", "hotel", "visa", "invoice"].includes(q.kind) || typeof q.q !== "string" || q.q.length > 80) throw new BadRequestException("Choose a supported lookup and up to 80 search characters");
  const contains = { contains: q.q.trim(), mode: "insensitive" as const }, take = 20;
  if (q.kind === "account") return (await db.chartOfAccount.findMany({ where: { OR: [{ code: contains }, { name: contains }] }, select: { id: true, code: true, name: true }, orderBy: { code: "asc" }, take })).map(a => ({ id: a.id, label: `${a.code} ${a.name}`, href: `/admin/reports?report=account-ledger&accountId=${encodeURIComponent(a.id)}` }));
  if (q.kind === "voucher") return (await db.journalEntry.findMany({ where: { OR: [{ entryNumber: contains }, { memo: contains }] }, select: { id: true, entryNumber: true }, orderBy: [{ date: "desc" }, { id: "desc" }], take })).map(j => ({ id: j.id, label: j.entryNumber, href: `/admin/manage/journals?record=${encodeURIComponent(j.id)}` }));
  if (q.kind === "ticket") return (await db.ticketSale.findMany({ where: { OR: [{ ticketNumber: contains }, { sector: contains }] }, select: { id: true, ticketNumber: true, sector: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take })).map(t => ({ id: t.id, label: `${t.ticketNumber || "Unnumbered ticket"} · ${t.sector || "Not recorded"}`, href: `/admin/manage/tickets?record=${encodeURIComponent(t.id)}` }));
  if (q.kind === "hotel") return (await db.hotelBooking.findMany({ where: { OR: [{ bookingNumber: contains }, { hotel: { name: contains } }] }, select: { id: true, bookingNumber: true, hotel: { select: { name: true } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take })).map(b => ({ id: b.id, label: `${b.bookingNumber} · ${b.hotel.name}`, href: `/admin/manage/hotel-bookings?record=${encodeURIComponent(b.id)}` }));
  return (await db.serviceInvoice.findMany({ where: { kind: q.kind === "visa" ? "VISA" : "GENERAL", invoiceNumber: contains }, select: { id: true, invoiceNumber: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take })).map(i => ({ id: i.id, label: i.invoiceNumber, href: `/admin/manage/service-invoices?record=${encodeURIComponent(i.id)}` }));
}
