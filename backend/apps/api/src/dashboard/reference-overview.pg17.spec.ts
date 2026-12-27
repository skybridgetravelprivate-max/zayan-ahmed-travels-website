import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { AuthUser } from "../auth/auth.types";
import { referenceOverview, dashboardLookup } from "./reference-overview";
import { DashboardController } from "./dashboard.controller";

test("PG17 reference dashboard preserves posted totals, company day, lookup types and read-only history", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const raw = process.env.ZAT_SYNTHETIC_DATABASE_URL!, url = new URL(raw);
  assert.equal(url.hostname, "127.0.0.1"); assert.equal(url.pathname, "/zat_synthetic_dashboard_reference"); assert.equal(process.env.DATABASE_URL, raw);
  const db = new PrismaClient({ datasourceUrl: raw });
  try {
    const tag = "SYN-DASH-" + randomUUID(), now = new Date("2098-01-02T01:00:00Z");
    const accounts: Record<string, string> = {};
    for (const [code, type] of [["1100", "ASSET"], ["1200", "ASSET"], ["1300", "ASSET"], ["2100", "LIABILITY"], ["4100", "REVENUE"], ["4200", "REVENUE"], ["4300", "REVENUE"], ["4400", "REVENUE"], ["4500", "REVENUE"], ["4600", "REVENUE"], ["4999", "REVENUE"], ["5200", "EXPENSE"]] as const) accounts[code] = (await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, name: "Synthetic " + code, type } })).id;
    const post = (code: string, amount: string, date = "2098-01-01T19:00:00Z", reverse = false, status: "POSTED" | "DRAFT" = "POSTED") => db.journalEntry.create({ data: { entryNumber: tag + "-" + randomUUID(), date: new Date(date), status, memo: tag, lines: { create: [{ accountId: accounts["1100"], debit: reverse ? "0" : amount, credit: reverse ? amount : "0" }, { accountId: accounts[code], debit: reverse ? amount : "0", credit: reverse ? "0" : amount }] } } });
    for (const code of ["4100", "4200", "4300", "4400", "4500", "4600"]) await post(code, "0.10");
    await post("4999", "0.11"); await post("4200", "0.03", undefined, true); await post("5200", "0.02", undefined, true);
    await post("4200", "100", "2098-01-01T18:59:59Z"); await post("4200", "500", "2098-01-02T02:00:00Z"); await post("4200", "999", undefined, false, "DRAFT");
    const customer = await db.customer.create({ data: { customerNumber: tag, fullName: tag } });
    const ticket = await db.ticketSale.create({ data: { ticketNumber: tag + "-TICKET", customerId: customer.id, status: "ISSUED", departureAt: new Date("2098-01-03T10:00:00Z"), sector: "SYN-SECTOR" } });
    await db.ticketSale.create({ data: { ticketNumber: tag + "-BOOKED", status: "BOOKED", departureAt: new Date("2098-01-03T11:00:00Z") } });
    const hotel = await db.hotel.create({ data: { hotelNumber: tag, name: tag, city: "Makkah", country: "Saudi Arabia" } });
    const booking = await db.hotelBooking.create({ data: { bookingNumber: tag + "-HOTEL", hotelId: hotel.id, checkIn: new Date("2098-01-03"), checkOut: new Date("2098-01-05"), nights: 2 } });
    await db.hotelBooking.create({ data: { bookingNumber: tag + "-CANCELLED", hotelId: hotel.id, checkIn: new Date("2098-01-03"), checkOut: new Date("2098-01-05"), nights: 2, cancelledAt: now, type: "CANCELLED" } });
    const visa = await db.serviceInvoice.create({ data: { invoiceNumber: tag + "-VISA", kind: "VISA" } });
    const invoice = await db.serviceInvoice.create({ data: { invoiceNumber: tag + "-GENERAL", kind: "GENERAL" } });
    const before = await Promise.all([db.journalEntry.count(), db.journalLine.count(), db.auditLog.count(), db.receipt.count(), db.numberSequence.findMany({ orderBy: { key: "asc" } })]);
    const overview = await db.$transaction(tx => referenceOverview(tx as never, now), { isolationLevel: "RepeatableRead" });
    assert.equal(overview.basis.timeZone, "Asia/Karachi"); assert.equal(overview.basis.from, "2098-01-01T19:00:00.000Z");
    assert.equal(overview.cards.totalSales, "0.68"); assert.equal(overview.cards.monthlyProfit, "0.66"); assert.equal(overview.cards.cashBalance, "100.66");
    assert.deepEqual(overview.cashMovement, { receipts: "0.71", payments: "0.05" });
    assert.equal(overview.postedSalesByService.ticket, "0.07"); assert.equal(overview.postedSalesByService.others, "0.21");
    assert.equal(Object.values(overview.postedSalesByService).reduce((n, value) => n + Math.round(Number(value) * 100), 0), 68);
    assert.equal(overview.previews.activity.length, 5);
    assert.ok(overview.previews.activity.every(row => Number(row.debit) > 0 && row.debit === row.credit), "activity previews must retain the complete balanced journal totals");
    assert.equal(overview.previews.flights.length, 1); assert.ok(overview.previews.flights[0].href.endsWith(ticket.id));
    assert.equal(overview.previews.checkIns.length, 1); assert.ok(overview.previews.checkIns[0].href.endsWith(booking.id)); assert.equal(overview.previews.checkOuts.length, 1);
    const admin = { id: "synthetic-dashboard", isSuperAdmin: true } as AuthUser;
    for (const [kind, id] of [["ticket", ticket.id], ["hotel", booking.id], ["visa", visa.id], ["invoice", invoice.id]] as const) {
      const options = await dashboardLookup(db as never, admin, { kind, q: tag });
      assert.ok(options.some(o => o.id === id)); assert.ok(options.length <= 20); assert.ok(options.every(o => o.href.startsWith("/admin/manage/") && !o.href.includes("undefined")));
      if (kind === "visa") assert.ok(!options.some(o => o.id === invoice.id));
      if (kind === "invoice") assert.ok(!options.some(o => o.id === visa.id));
    }
    assert.ok((await dashboardLookup(db as never, admin, { kind: "account", q: "1100" }))[0].href.includes("accountId="));
    assert.equal((await dashboardLookup(db as never, admin, { kind: "voucher", q: tag })).length, 12);
    await assert.rejects(dashboardLookup(db as never, { isSuperAdmin: false } as AuthUser, { kind: "account", q: "" }), { status: 403 });
    await assert.rejects(dashboardLookup(db as never, admin, { kind: "unknown", q: "" }), { status: 400 });
    await assert.rejects(dashboardLookup(db as never, admin, { kind: "account", q: "x".repeat(81) }), { status: 400 });
    assert.throws(() => new DashboardController(db as never).overview({ user: { isSuperAdmin: false } } as never), { status: 403 });
    assert.deepEqual(await Promise.all([db.journalEntry.count(), db.journalLine.count(), db.auditLog.count(), db.receipt.count(), db.numberSequence.findMany({ orderBy: { key: "asc" } })]), before);
  } finally { await db.$disconnect(); }
});
