import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { ReportsService } from "./reports.service";
import { reportCsv } from "./csv";

test("PG17 consultant activity joins six voucher families once, preserves snapshots and reversals without writes", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    const tag = randomUUID(), date = new Date("2096-01-01T00:00:00.000Z");
    const branch = await db.branch.create({ data: { code: tag, name: "Synthetic consultant branch" } });
    const otherBranch = await db.branch.create({ data: { code: randomUUID(), name: "Synthetic other branch" } });
    const user = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic report operator", passwordHash: "invalid" } });
    const customer = await db.customer.create({ data: { customerNumber: tag, fullName: "Synthetic report customer", branchId: branch.id } });
    const consultant = await db.consultant.create({ data: { code: tag, name: "Current name" } });
    const other = await db.consultant.create({ data: { code: randomUUID(), name: "Other consultant" } });
    const snapshotName = "=Saved " + tag;
    const accounts: Record<string, string> = {};
    for (const [code, type] of [["1300", "ASSET"], ["2100", "LIABILITY"], ["4200", "REVENUE"], ["5100", "EXPENSE"]] as const) accounts[code] = (await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, name: "Synthetic consultant account", type } })).id;
    const ticketVoucher = await db.entryVoucher.create({ data: { id: randomUUID(), voucherNumber: randomUUID(), kind: "TICKET", date, branchId: branch.id, createdById: user.id, fingerprint: "synthetic" } });
    const tickets = await Promise.all([0,1].map(() => db.ticketSale.create({ data: { ticketNumber: randomUUID(), customerId: customer.id, branchId: branch.id, entryVoucherId: ticketVoucher.id } })));
    const transport = await db.transportInvoice.create({ data: { invoiceNumber: randomUUID(), branchId: branch.id, createdById: user.id, fingerprint: "synthetic", date } });
    const trip = await db.transportBooking.create({ data: { bookingNumber: randomUUID(), customerId: customer.id, branchId: branch.id, invoiceId: transport.id, tripDate: date } });
    const hotel = await db.hotel.create({ data: { hotelNumber: randomUUID(), name: "Synthetic consultant hotel", city: "Makkah", country: "Saudi Arabia" } });
    const stay = await db.hotelBooking.create({ data: { bookingNumber: randomUUID(), customerId: customer.id, branchId: branch.id, hotelId: hotel.id, checkIn: date, checkOut: new Date("2096-01-02T00:00:00Z"), nights: 1 } });
    const pkg = await db.umrahBooking.create({ data: { bookingNumber: randomUUID(), customerId: customer.id, branchId: branch.id } });
    const general = await db.serviceInvoice.create({ data: { invoiceNumber: randomUUID(), kind: "GENERAL", customerId: customer.id, branchId: branch.id } });
    const visa = await db.serviceInvoice.create({ data: { invoiceNumber: randomUUID(), kind: "VISA", customerId: customer.id, branchId: branch.id } });
    for (const [kind, sourceId] of [["TICKET", ticketVoucher.id], ["TRANSPORT", transport.id], ["HOTEL", stay.id], ["PACKAGE", pkg.id], ["GENERAL", general.id], ["VISA", visa.id]]) await db.invoiceContext.create({ data: { id: randomUUID(), kind, sourceId, branchId: branch.id, createdById: user.id, consultantId: consultant.id, consultantName: snapshotName, manualVoucherNo: "SYN-REF" } });
    const sources = [["ticket", tickets[0].id], ["ticket", tickets[1].id], ["transport", trip.id], ["reservation", stay.id], ["umrah", pkg.id], ["service", general.id], ["visa", visa.id]];
    const journal = (module: string, sourceId: string, day: string, reverse = false, status: "POSTED" | "REVERSED" | "DRAFT" = "POSTED", branchId = branch.id) => db.journalEntry.create({ data: { entryNumber: randomUUID(), module, sourceId, date: new Date(day), kind: reverse ? "REVERSAL" : "SALE", status, branchId, lines: { create: [
      { accountId: accounts["1300"], debit: reverse ? "0" : "0.30", credit: reverse ? "0.30" : "0" },
      { accountId: accounts["4200"], debit: reverse ? "0.30" : "0", credit: reverse ? "0" : "0.30" },
      { accountId: accounts["5100"], debit: reverse ? "0" : "0.10", credit: reverse ? "0.10" : "0" },
      { accountId: accounts["2100"], debit: reverse ? "0.10" : "0", credit: reverse ? "0" : "0.10" },
    ] } } });
    for (const [module, sourceId] of sources) await journal(module, sourceId, date.toISOString(), false, module === "service" ? "REVERSED" : "POSTED");
    await journal("service", general.id, "2096-01-02T23:59:59.999Z", true);
    await journal("service", general.id, date.toISOString(), false, "DRAFT");
    await journal("service", general.id, date.toISOString(), false, "POSTED", otherBranch.id);
    await journal("service", general.id, "2096-01-03T00:00:00Z");
    await journal("service", "missing-source", date.toISOString());
    await db.invoiceContext.create({ data: { id: randomUUID(), kind: "GENERAL", sourceId: visa.id, branchId: branch.id, createdById: user.id, consultantId: other.id, consultantName: "Wrong source kind" } });
    const reports = new ReportsService(db as never, {} as never), q = { from: "2096-01-01", to: "2096-01-01", consultantId: consultant.id };
    const counts = { journals: await db.journalEntry.count(), contexts: await db.invoiceContext.count() };
    const result = await reports.run("consultant-activity", q);
    assert.equal(result.total, 6);
    assert.ok(result.rows.every(row => row.consultant === snapshotName && row.commission === "Not recorded" && row.manualReference === "SYN-REF"));
    assert.equal(result.rows.reduce((n, row) => n.plus(String(row.selling)), new Prisma.Decimal(0)).toFixed(2), "2.10");
    const ticket = result.rows.find(row => row.type === "TICKET")!;
    assert.equal(ticket.buying, "0.20"); assert.equal(ticket.selling, "0.60"); assert.equal(ticket.profit, "0.40"); assert.equal(ticket.sources, "2");
    const both = await reports.run("consultant-activity", { ...q, to: "2096-01-02" });
    const offset = both.rows.find(row => row.type === "GENERAL" && row.date === "2096-01-02")!;
    assert.equal(offset.buying, "-0.10"); assert.equal(offset.selling, "-0.30"); assert.equal(offset.profit, "-0.20");
    assert.equal((await reports.run("consultant-activity", { ...q, consultantId: other.id })).total, 0);
    assert.equal((await reports.run("consultant-activity", { ...q, pageSize: "4", page: "2" })).rows.length, 2);
    assert.match(reportCsv(result.rows), /'=Saved/);
    assert.match(result.dateBasis!, /Commission was not captured/);
    assert.deepEqual({ journals: await db.journalEntry.count(), contexts: await db.invoiceContext.count() }, counts);
  } finally { await db.$disconnect(); }
});
