import { readInvoiceContext } from "../finance/invoice-context";
import { ResourcesService } from "../resources/resources.service";
import { ReportsService } from "../reports/reports.service";
import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";
import { postTicketVoucher, ticketVoucherId, ticketVoucherSubmission } from "./ticket-vouchers";
import { AccountingService } from "../finance/accounting.service";
import { AuditService } from "../common/audit.service";
import { SequenceService } from "../common/sequence.service";
import type { AuthUser } from "../auth/auth.types";

test("PG17 multi-ticket atomic issuance, actor-scoped retries and branch rejection", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const target = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(target.hostname, "127.0.0.1"); assert.match(target.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: target.toString() });
  try {
    const [server] = await db.$queryRaw<{ version: number }[]>`SELECT current_setting('server_version_num')::int AS version`;
    assert.ok(server.version >= 170000 && server.version < 180000);
    for (const [code, type] of [["1300", "ASSET"], ["2100", "LIABILITY"], ["4200", "REVENUE"], ["5100", "EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, name: "Synthetic batch account", type } });
    const tag = randomUUID();
    const branch = await db.branch.create({ data: { code: tag, name: "Synthetic batch branch" } });
    const foreign = await db.branch.create({ data: { code: randomUUID(), name: "Synthetic foreign batch branch" } });
    const staff = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic batch operator", passwordHash: "invalid" } });
    const customer = await db.customer.create({ data: { customerNumber: tag, fullName: "Synthetic batch customer", branchId: branch.id } });
    const other = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Synthetic foreign batch customer", branchId: foreign.id } });
    const supplier = await db.supplier.create({ data: { name: "Synthetic batch supplier" } });
    const user = { id: staff.id, isSuperAdmin: false, permissions: ["ticket.view", "ticket.create"], branchIds: [branch.id], defaultBranchId: branch.id } as AuthUser;
    const audit = new AuditService(db as never), seq = new SequenceService(db as never), accounting = new AccountingService(db as never, seq, audit);
    const rows = [0, 1].map(i => ({ ticketNumber: `${tag}-${i}`, customerId: customer.id, supplierId: supplier.id, gds: i === 0 ? "SABRE" : "WEB", sectorType: "INTERNATIONAL", fare: "0.10", tax: "0.20", cost: "0.10", flights: [{ flightNumber: "SYN1", from: "ISB", to: "DOH", departureAt: "2035-01-02T10:00:00Z", arrivalAt: "2035-01-02T12:00:00Z" }, { flightNumber: "SYN2", from: "DOH", to: "KUL", departureAt: "2035-01-02T14:00:00Z", arrivalAt: "2035-01-02T18:00:00Z" }] }));
    const body = { context: { manualVoucherNo: "SYN-TICKET" }, date: "2035-01-02", notes: "Synthetic two-ticket voucher", tickets: rows };
    const key = randomUUID(), id = ticketVoucherId(user.id, key);
    const results = await Promise.all(Array.from({ length: 4 }, () => postTicketVoucher(db as never, seq, accounting, audit, user, body, key)));
    assert.equal(new Set(results.map(r => r.id)).size, 1);
    assert.match(results[0].voucherNumber, /^ZAT-TV-/);
    assert.equal((await db.invoiceContext.findUniqueOrThrow({ where: { kind_sourceId: { kind: "TICKET", sourceId: id } } })).manualVoucherNo, "SYN-TICKET");
    assert.deepEqual(await readInvoiceContext(db as never, user, "TICKET", id), { manualVoucherNo: "SYN-TICKET", consultantName: null, shirkaName: null });
    assert.equal(await db.entryVoucher.count({ where: { id } }), 1);
    assert.equal(await db.ticketSale.count({ where: { id: { startsWith: `${id}_` } } }), 2);
    assert.equal((results[0].tickets[0].sectors as { gds: string }).gds, "SABRE");
    assert.equal((results[0].tickets[1].sectors as { sectorType: string }).sectorType, "INTERNATIONAL");
    const gdsReports = new ReportsService(db as never, accounting);
    const gdsBefore = await db.journalEntry.count();
    const gdsRows = await gdsReports.run("gds-tickets", { from: "2035-01-02", to: "2035-01-02" });
    const ownGdsRows = gdsRows.rows.filter(row => row.voucher === results[0].voucherNumber);
    assert.equal(ownGdsRows.length, 2);
    assert.deepEqual(new Set(ownGdsRows.map(row => row.gds)), new Set(["SABRE", "WEB"]));
    assert.ok(ownGdsRows.every(row => row.buying === "0.10" && row.selling === "0.30" && row.profit === "0.20" && row.currency === "PKR"));
    const sabre = await gdsReports.run("gds-tickets", { from: "2035-01-02", to: "2035-01-02", gds: "SABRE" });
    assert.equal(sabre.rows.filter(row => row.voucher === results[0].voucherNumber).length, 1);
    const unknownGds = await gdsReports.run("gds-tickets", { from: "2035-01-02", to: "2035-01-02", gds: "NOT_RECORDED" });
    assert.ok(!unknownGds.rows.some(row => row.voucher === results[0].voucherNumber));
    await assert.rejects(gdsReports.run("gds-tickets", { from: "2035-01-02", to: "2035-01-02", gds: "FORGED" }), { status: 400 });
    await assert.rejects(gdsReports.run("gds-tickets", { from: "2035-01-02" }), { status: 400 });
    assert.equal(await db.journalEntry.count(), gdsBefore);
    await assert.rejects(postTicketVoucher(db as never, seq, accounting, audit, user, { ...body, tickets: body.tickets.map((row, index) => index === 0 ? { ...row, gds: "AMADEUS" } : row) }, key), { status: 409 });

    for (const ticket of results[0].tickets) {
      assert.equal(ticket.net.toFixed(2), "0.30"); assert.equal(ticket.profit.toFixed(2), "0.20");
      assert.equal(ticket.entryVoucherId, id);
      assert.equal(ticket.sector, "ISB-DOH-KUL");
      assert.equal((ticket.sectors as { flights: unknown[] }).flights.length, 2);
      assert.equal(ticket.paidAmount.toFixed(2), "0.00"); assert.equal(ticket.branchId, branch.id);
      const journals = await db.journalEntry.findMany({ where: { sourceId: ticket.id }, include: { lines: true } });
      assert.equal(journals.length, 2);
      for (const j of journals) {
        assert.equal(j.date.toISOString(), "2035-01-02T00:00:00.000Z");
        assert.equal(j.lines.reduce((n, l) => n.plus(l.debit).minus(l.credit), new Prisma.Decimal(0)).toFixed(2), "0.00");
      }
    }
    const reports = new ReportsService(db as never, accounting);
    const scheduled = await reports.run("upcoming-flights", { from: "2035-01-02", to: "2035-01-02" });
    assert.equal(scheduled.rows.filter(row => String(row.ticket).startsWith(tag)).length, 2);
    assert.equal(scheduled.rows.find(row => row.ticket === `${tag}-0`)?.departureUTC, "2035-01-02T10:00:00.000Z");
    assert.equal((await reports.run("upcoming-flights", { from: "2035-01-03", to: "2035-01-03" })).rows.filter(row => String(row.ticket).startsWith(tag)).length, 0);
    await assert.rejects(reports.run("upcoming-flights", {}), { status: 400 });
    const trip = await db.transportBooking.create({ data: { bookingNumber: tag, customerId: customer.id, branchId: branch.id, tripDate: new Date("2035-01-02T23:59:59.999Z"), status: "Reserved", paxCount: 2 } });
    await db.transportBooking.create({ data: { bookingNumber: randomUUID(), customerId: customer.id, branchId: branch.id, tripDate: trip.tripDate, status: "Cancelled" } });
    const transport = await reports.run("nearby-transport", { from: "2035-01-02", to: "2035-01-02" });
    assert.equal(transport.rows.filter(row => row.customer === "Synthetic batch customer").length, 1);
    assert.equal(transport.rows.find(row => row.booking === tag)?.tripDateUTC, "2035-01-02T23:59:59.999Z");
    assert.equal((await reports.run("nearby-transport", { from: "2035-01-03", to: "2035-01-03" })).rows.filter(row => row.booking === tag).length, 0);
    const resources = new ResourcesService(db as never, seq, audit);
    const publicVoucher = await resources.get("entry-vouchers", id, user);
    assert.equal(publicVoucher.voucherNumber, results[0].voucherNumber);
    assert.equal("fingerprint" in publicVoucher, false);
    const history = await resources.list("entry-vouchers", user, { fingerprint: "must-not-filter-private-proof" });
    assert.equal((history.data as { id: string }[]).some(r => r.id === id), true);
    assert.equal(JSON.stringify(history).includes('"fingerprint"'), false);
    const foreignUser = { ...user, defaultBranchId: foreign.id, branchIds: [foreign.id] };
    await assert.rejects(resources.get("entry-vouchers", id, foreignUser));
    await assert.rejects(resources.update("entry-vouchers", id, { ...user, isSuperAdmin: true }, { fingerprint: "forged" }));
    await assert.rejects(resources.remove("entry-vouchers", id, { ...user, isSuperAdmin: true }));
    assert.equal((await ticketVoucherSubmission(db as never, user, key)).tickets.length, 2);
    await assert.rejects(postTicketVoucher(db as never, seq, accounting, audit, user, { ...body, notes: "Changed" }, key), { status: 409 });
    const invalidKey = randomUUID(), invalidId = ticketVoucherId(user.id, invalidKey);
    await assert.rejects(postTicketVoucher(db as never, seq, accounting, audit, user, { ...body, tickets: rows.map((r, i) => ({ ...r, ticketNumber: randomUUID(), customerId: i ? other.id : customer.id })) }, invalidKey));
    assert.equal(await db.entryVoucher.count({ where: { id: invalidId } }), 0);
    assert.equal(await db.ticketSale.count({ where: { id: { startsWith: `${invalidId}_` } } }), 0);
    assert.equal(await db.journalEntry.count({ where: { sourceId: { startsWith: `${invalidId}_` } } }), 0);
    const failureKey = randomUUID(), failureId = ticketVoucherId(user.id, failureKey);
    const failing = { log: async () => { throw new Error("Synthetic batch audit failure"); } } as unknown as AuditService;
    await assert.rejects(postTicketVoucher(db as never, seq, accounting, failing, user, { ...body, tickets: rows.map(r => ({ ...r, ticketNumber: randomUUID() })) }, failureKey), /Synthetic batch audit failure/);
    assert.equal(await db.entryVoucher.count({ where: { id: failureId } }), 0);
    assert.equal(await db.ticketSale.count({ where: { id: { startsWith: `${failureId}_` } } }), 0);
    const inactiveKey = randomUUID(), inactiveId = ticketVoucherId(user.id, inactiveKey);
    await db.supplier.update({ where: { id: supplier.id }, data: { status: "INACTIVE" } });
    try {
      await assert.rejects(postTicketVoucher(db as never, seq, accounting, audit, user, { ...body, tickets: rows.map(r => ({ ...r, ticketNumber: randomUUID() })) }, inactiveKey), { status: 404 });
      assert.equal(await db.ticketSale.count({ where: { id: { startsWith: `${inactiveId}_` } } }), 0);
      assert.equal((await postTicketVoucher(db as never, seq, accounting, audit, user, body, key)).tickets.length, 2);
    } finally { await db.supplier.update({ where: { id: supplier.id }, data: { status: "ACTIVE" } }); }
    await db.auditLog.delete({ where: { id } });
    await assert.rejects(postTicketVoucher(db as never, seq, accounting, audit, user, body, key), { status: 409 });
    assert.equal(await db.ticketSale.count({ where: { id: { startsWith: `${id}_` } } }), 2);
  } finally { await db.$disconnect(); }
});
