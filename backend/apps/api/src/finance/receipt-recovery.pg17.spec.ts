import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { PrismaClient } from "@prisma/client";
import { FinanceController } from "./finance.controller";
import { AccountingService } from "./accounting.service";
import { AuditService } from "../common/audit.service";
import { SequenceService } from "../common/sequence.service";

const url = process.env.ZAT_SYNTHETIC_DATABASE_URL;
test("PG17 receipt recovery cannot be bypassed by another tab, key or staff user", { skip: !url }, async t => {
  const target = new URL(url!);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(target.hostname));
  assert.match(target.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    const [server] = await db.$queryRaw<{ version: number }[]>`SELECT current_setting('server_version_num')::int AS version`;
    assert.ok(server.version >= 170000 && server.version < 180000);
    for (const code of ["1100", "1300", "4100"]) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, name: "Synthetic account", type: code === "4100" ? "REVENUE" : "ASSET" } });
    const branch = await db.branch.create({ data: { code: randomUUID(), name: "Synthetic recovery branch" } });
    const staff = await db.user.create({ data: { email: `${randomUUID()}@example.test`, username: randomUUID(), fullName: "Synthetic recovery staff", passwordHash: "invalid" } });
    const second = await db.user.create({ data: { email: `${randomUUID()}@example.test`, username: randomUUID(), fullName: "Other synthetic staff", passwordHash: "invalid" } });
    const customer = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Synthetic recovery customer", branchId: branch.id } });
    const booking = await db.umrahBooking.create({ data: { bookingNumber: randomUUID(), customerId: customer.id, branchId: branch.id, net: 1000, sellingPrice: 1000, balance: 1000 } });
    const req = { user: { id: staff.id, isSuperAdmin: true, branchIds: [branch.id], defaultBranchId: branch.id } } as never;
    const otherReq = { user: { id: second.id, isSuperAdmin: true, branchIds: [branch.id], defaultBranchId: branch.id } } as never;
    const seq = new SequenceService(db as never), audit = new AuditService(db as never);
    const accounting = new AccountingService(db as never, seq, audit);
    const finance = new FinanceController(db as never, seq, audit, accounting);
    await accounting.postSale({ userId: staff.id, module: "umrah", sourceId: booking.id, amount: 1000, customerId: customer.id, branchId: branch.id });
    const body = { bookingId: booking.id, amount: 100, method: "CASH" }, key = randomUUID();
    await t.test("receipt source reads exact totals without posting and rejects invalid or unauthorized sources", async () => {
      const before = [await db.receipt.count(), await db.journalEntry.count(), await db.auditLog.count()];
      assert.deepEqual(await finance.receiptSource("bookingId", booking.id, req), { source: "bookingId", sourceId: booking.id, currency: "PKR", total: "1000.00", paid: "0.00", outstanding: "1000.00", canReceive: true });
      await assert.rejects(finance.receiptSource("customerId", customer.id, req), { status: 400 });
      await assert.rejects(finance.receiptSource("bookingId", "bad/id", req), { status: 400 });
      await assert.rejects(finance.receiptSource("bookingId", randomUUID(), req), { status: 404 });
      await assert.rejects(finance.receiptSource("bookingId", booking.id, { user: { ...(req as unknown as { user: object }).user, isSuperAdmin: false } } as never), { status: 403 });
      assert.deepEqual([await db.receipt.count(), await db.journalEntry.count(), await db.auditLog.count()], before);
    });
    const receipt = await finance.createReceipt(body, req, key);
    await t.test("saved receipt summary reconciles source and recovery returns only explicit invoice links", async () => {
      const summary = await finance.receiptSource("bookingId", booking.id, req);
      assert.equal(summary.paid, "100.00"); assert.equal(summary.outstanding, "900.00");
      const recovered = await finance.receiptSubmission(key, req);
      assert.equal(recovered.bookingId, booking.id); assert.equal(recovered.serviceInvoiceId, null);
      assert.equal("submissionFingerprint" in recovered, false); assert.equal("createdById" in recovered, false);
    });
    await t.test("same key replays across controller restart, while new keys/users and missing keys cannot duplicate", async () => {
      const restarted = new FinanceController(db as never, seq, audit, accounting);
      assert.equal((await restarted.createReceipt(body, req, key)).id, receipt.id);
      await assert.rejects(restarted.createReceipt(body, req, randomUUID()), { status: 409 });
      await assert.rejects(restarted.createReceipt(body, otherReq, randomUUID()), { status: 409 });
      await assert.rejects(restarted.createReceipt(body, req), { status: 400 });
      await assert.rejects(restarted.createReceipt({ ...body, amount: 101 }, req, key), { status: 409 });
      assert.equal(await db.receipt.count({ where: { bookingId: booking.id } }), 1);
    });
    await t.test("recovery lookup is scoped to the submitting staff user", async () => {
      assert.equal((await finance.receiptSubmission(key, req)).id, receipt.id);
      await assert.rejects(finance.receiptSubmission(key, otherReq), { status: 404 });
    });
    await t.test("review requires acknowledgement and rolls back on audit failure", async () => {
      await assert.rejects(finance.reviewReceipt(receipt.id, {}, req), { status: 400 });
      const broken = new FinanceController(db as never, seq, { log: async () => { throw Error("synthetic review failure"); } } as never, accounting);
      await assert.rejects(broken.reviewReceipt(receipt.id, { reviewed: true }, req), /synthetic review failure/);
      await assert.rejects(finance.createReceipt(body, req, randomUUID()), { status: 409 });
      assert.equal(await db.auditLog.count({ where: { entityId: receipt.id, action: "REVIEW_RECEIPT" } }), 0);
    });
    await t.test("explicit review is idempotent and permits one new intentional payment", async () => {
      await Promise.all([finance.reviewReceipt(receipt.id, { reviewed: true }, req), finance.reviewReceipt(receipt.id, { reviewed: true }, req)]);
      assert.equal(await db.auditLog.count({ where: { entityId: receipt.id, action: "REVIEW_RECEIPT" } }), 1);
      const outcomes = await Promise.allSettled([finance.createReceipt(body, req, randomUUID()), finance.createReceipt(body, req, randomUUID())]);
      assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
      assert.equal(await db.receipt.count({ where: { bookingId: booking.id } }), 2);
      assert.equal((await finance.createReceipt(body, req, key)).id, receipt.id);
      const current = await db.umrahBooking.findUniqueOrThrow({ where: { id: booking.id } });
      assert.equal(current.paid.toFixed(2), "200.00"); assert.equal(current.balance.toFixed(2), "800.00");
    });
    await t.test("closed or unreconciled sources cannot be offered as receivable", async () => {
      await db.umrahBooking.update({ where: { id: booking.id }, data: { status: "CANCELLED" } });
      assert.equal((await finance.receiptSource("bookingId", booking.id, req)).canReceive, false);
      await db.umrahBooking.update({ where: { id: booking.id }, data: { status: "CONFIRMED", paid: 201 } });
      assert.equal((await finance.receiptSource("bookingId", booking.id, req)).canReceive, false);
      await db.umrahBooking.update({ where: { id: booking.id }, data: { paid: 200 } });
    });
    await t.test("all form source types preserve exact totals and status without financial writes", async () => {
      const common = { customerId: customer.id, branchId: branch.id };
      const hotel = await db.hotel.create({ data: { hotelNumber: randomUUID(), name: "Synthetic receiving hotel", city: "Synthetic", country: "Synthetic" } });
      const stay = await db.hotelBooking.create({ data: { ...common, bookingNumber: randomUUID(), hotelId: hotel.id, checkIn: new Date("2098-01-01"), checkOut: new Date("2098-01-02"), nights: 1, net: "0.03", balance: "0.03" } });
      const trip = await db.transportBooking.create({ data: { ...common, bookingNumber: randomUUID(), tripDate: new Date("2098-01-01"), sellingPrice: "0.03" } });
      const ticket = await db.ticketSale.create({ data: { ...common, ticketNumber: randomUUID(), net: "0.03", status: "ISSUED" } });
      const star = await db.starBooking.create({ data: { ...common, bookingNumber: randomUUID(), sellingPrice: "0.03" } });
      const general = await db.serviceInvoice.create({ data: { ...common, invoiceNumber: randomUUID(), kind: "GENERAL", status: "POSTED", net: "0.03" } });
      const visa = await db.serviceInvoice.create({ data: { ...common, invoiceNumber: randomUUID(), kind: "VISA", status: "POSTED", net: "0.03" } });
      const before = [await db.receipt.count(), await db.journalEntry.count(), await db.auditLog.count()];
      for (const [source, id] of [["hotelBookingId", stay.id], ["transportBookingId", trip.id], ["ticketSaleId", ticket.id], ["starBookingId", star.id], ["serviceInvoiceId", general.id], ["serviceInvoiceId", visa.id]]) {
        const value = await finance.receiptSource(source, id, req);
        assert.equal(value.outstanding, "0.03"); assert.equal(value.canReceive, true);
        assert.equal(value.sourceId, id); assert.equal(value.source, source);
      }
      await db.hotelBooking.update({ where: { id: stay.id }, data: { cancelledAt: new Date() } });
      await db.transportBooking.update({ where: { id: trip.id }, data: { status: "CANCELLED" } });
      await db.ticketSale.update({ where: { id: ticket.id }, data: { status: "REFUNDED" } });
      await db.serviceInvoice.update({ where: { id: visa.id }, data: { status: "CANCELLED" } });
      for (const [source, id] of [["hotelBookingId", stay.id], ["transportBookingId", trip.id], ["ticketSaleId", ticket.id], ["serviceInvoiceId", visa.id]]) assert.equal((await finance.receiptSource(source, id, req)).canReceive, false);
      assert.deepEqual([await db.receipt.count(), await db.journalEntry.count(), await db.auditLog.count()], before);
    });
  } finally { await db.$disconnect(); }
});
