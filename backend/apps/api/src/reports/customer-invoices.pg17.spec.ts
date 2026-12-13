import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { ReportsService } from "./reports.service";
import { reportCsv } from "./csv";

test("PG17 combined customer invoices reconcile linked receivables and credits across service modules without writes", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    const customer = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Synthetic combined invoice customer" } });
    const foreign = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Synthetic other invoice customer" } });
    const ar = await db.chartOfAccount.upsert({ where: { code: "1300" }, update: {}, create: { code: "1300", name: "Receivables", type: "ASSET" } });
    const child = await db.chartOfAccount.create({ data: { code: randomUUID(), name: "Historical receivables", type: "ASSET", parentId: ar.id, deletedAt: new Date() } });
    const otherAccount = await db.chartOfAccount.create({ data: { code: randomUUID(), name: "Non receivables", type: "ASSET" } });
    const ticket = await db.ticketSale.create({ data: { ticketNumber: "SYN-" + randomUUID(), customerId: customer.id, net: "888.88", cost: "777.77" } });
    const hotel = await db.hotel.create({ data: { hotelNumber: randomUUID(), name: "Synthetic combined hotel", city: "Makkah", country: "Saudi Arabia" } });
    const hotelBooking = await db.hotelBooking.create({ data: { bookingNumber: randomUUID(), customerId: customer.id, hotelId: hotel.id, checkIn: new Date("2094-02-01"), checkOut: new Date("2094-02-02"), nights: 1 } });
    const trip = await db.transportBooking.create({ data: { bookingNumber: randomUUID(), customerId: customer.id, tripDate: new Date("2094-03-01") } });
    const pkg = await db.umrahBooking.create({ data: { bookingNumber: randomUUID(), customerId: customer.id } });
    const general = await db.serviceInvoice.create({ data: { invoiceNumber: "=SYN-" + randomUUID(), customerId: customer.id } });
    const visa = await db.serviceInvoice.create({ data: { invoiceNumber: randomUUID(), kind: "VISA", customerId: customer.id } });
    const journal = (module: string, sourceId: string, date: string, debit: string, credit = "0", kind = "SALE", status: "POSTED" | "REVERSED" | "DRAFT" = "POSTED", partyId = customer.id, accountId = ar.id) => db.journalEntry.create({ data: {
      entryNumber: randomUUID(), module, sourceId, kind, status, date: new Date(date), lines: { create: { accountId, debit, credit, partyType: "customer", partyId } },
    } });
    const first = await journal("ticket", ticket.id, "2094-01-01T00:00:00Z", "0.10");
    await journal("ticket", ticket.id, "2094-01-02T12:00:00Z", "0.20");
    await journal("ticket", ticket.id, "2094-01-03T12:00:00Z", "0", "0.12", "RECEIPT");
    await journal("ticket", ticket.id, "2094-02-01T00:00:00Z", "0", "9", "RECEIPT");
    for (const [module, source] of [["reservation", hotelBooking], ["transport", trip], ["umrah", pkg], ["service", general], ["visa", visa]] as const) await journal(module, source.id, "2094-01-31T23:59:59.999Z", "0.01", "0", "SALE", "POSTED", customer.id, child.id);
    await db.journalEntry.update({ where: { id: first.id }, data: { status: "REVERSED" } });
    await journal("ticket", ticket.id, "2094-01-04T12:00:00Z", "0", "0.10", "REVERSAL");
    await journal("accounts", "unallocated", "2094-01-01T00:00:00Z", "0", "99", "RECEIPT");
    await journal("ticket", "missing-source", "2094-01-01T00:00:00Z", "88");
    await journal("ticket", ticket.id, "2094-01-01T00:00:00Z", "77", "0", "SALE", "DRAFT");
    await journal("ticket", ticket.id, "2094-01-01T00:00:00Z", "66", "0", "SALE", "POSTED", foreign.id);
    await journal("ticket", ticket.id, "2094-01-01T00:00:00Z", "55", "0", "SALE", "POSTED", customer.id, otherAccount.id);
    await journal("service", visa.id, "2094-01-01T00:00:00Z", "44"); // typed visa source cannot be treated as general
    const previous = await db.ticketSale.create({ data: { customerId: customer.id } });
    await journal("ticket", previous.id, "2093-12-31T23:59:59.999Z", "11");
    await journal("ticket", previous.id, "2094-01-10T00:00:00Z", "0", "1", "RECEIPT");
    const reports = new ReportsService(db as never, {} as never), q = { partyId: customer.id, from: "2094-01-01", to: "2094-01-31" }, count = await db.journalEntry.count();
    const result = await reports.run("customer-invoices", q);
    assert.equal(result.total, 6);
    assert.deepEqual(new Set(result.rows.map(row => row.service)), new Set(["Ticket", "Hotel", "Transport", "Package", "General", "Visa"]));
    const row = result.rows.find(r => r.invoice === ticket.ticketNumber)!;
    assert.equal(row.debit, "0.30"); assert.equal(row.credit, "0.22"); assert.equal(row.balance, "0.08"); assert.equal(row.saleDate, "2094-01-01");
    assert.equal(result.totals.debit, "0.35"); assert.equal(result.totals.credit, "0.22");
    assert.ok(!JSON.stringify(result.rows).includes("777.77"));
    assert.match(reportCsv(result.rows), /'=SYN-/);
    assert.equal((await reports.run("customer-invoices", { ...q, page: "2", pageSize: "4" })).rows.length, 2);
    assert.equal((await reports.run("customer-invoices", { ...q, partyId: foreign.id })).total, 0);
    const large = await db.ticketSale.create({ data: { customerId: customer.id, ticketNumber: randomUUID() } });
    await journal("ticket", large.id, "2094-02-01T00:00:00Z", "90071992547409.91");
    assert.equal((await reports.run("customer-invoices", { ...q, from: "2094-02-01", to: "2094-02-01" })).rows[0].balance, "90071992547409.91");
    for (const invalid of [{ ...q, partyId: "" }, { partyId: customer.id }, { ...q, to: "2095-02-01" }]) await assert.rejects(reports.run("customer-invoices", invalid), { status: 400 });
    await assert.rejects(reports.run("customer-invoices", { ...q, partyId: "missing-customer" }), { status: 404 });
    assert.equal(await db.journalEntry.count(), count + 1);
    const recoveryCount = await db.journalEntry.count();
    const recovery = await reports.run("recovery", { from: q.from, to: q.to });
    const pendingTicket = recovery.rows.find(r => r.invoice === ticket.ticketNumber)!;
    assert.equal(pendingTicket.balance, "0.08"); assert.equal(pendingTicket.daysPending, 30); assert.equal(pendingTicket.ageBand, "0–30");
    assert.equal(recovery.rows.filter(row => row.customerNumber === customer.customerNumber).length, 6);
    assert.match(recovery.dateBasis!, /not contractual overdue/);
    assert.equal((await reports.run("recovery", { ...q, partyId: foreign.id })).total, 0);
    const feb = await reports.run("recovery", { from: "2094-01-01", to: "2094-02-01", partyId: customer.id });
    assert.ok(!feb.rows.some(row => row.invoice === ticket.ticketNumber)); // The later allocated credit is now included.
    assert.equal(feb.rows.find(row => row.invoice === large.ticketNumber)?.balance, "90071992547409.91");
    for (const [days, band] of [[30, "0–30"], [31, "31–60"], [60, "31–60"], [61, "61–90"], [90, "61–90"], [91, "91+"]] as const) {
      const cutoff = new Date("2094-02-01T00:00:00.000Z"); cutoff.setUTCDate(cutoff.getUTCDate() + days);
      const to = cutoff.toISOString().slice(0, 10);
      const result = await reports.run("recovery", { from: "2094-02-01", to, partyId: customer.id });
      const record = result.rows.find(row => row.invoice === large.ticketNumber)!;
      assert.equal(record.daysPending, days); assert.equal(record.ageBand, band);
    }
    await assert.rejects(reports.run("recovery", { from: q.from }), { status: 400 });
    await assert.rejects(reports.run("recovery", { ...q, partyId: "bad/id" }), { status: 400 });
    await assert.rejects(reports.run("recovery", { ...q, partyId: "missing-customer" }), { status: 404 });
    assert.equal(await db.journalEntry.count(), recoveryCount);
  } finally { await db.$disconnect(); }
});
