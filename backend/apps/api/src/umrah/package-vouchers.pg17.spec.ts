import { readInvoiceContext } from "../finance/invoice-context";
import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";
import { postPackageVoucher, packageSubmission } from "./package-vouchers";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { AccountingService } from "../finance/accounting.service";
import { ReportsService } from "../reports/reports.service";
import type { AuthUser } from "../auth/auth.types";

test("PG17 package atomic retry, multi-supplier cost and scoped recovery", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const target = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(target.hostname, "127.0.0.1"); assert.match(target.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: target.toString() });
  try {
    const [server] = await db.$queryRaw<{ version: number }[]>`SELECT current_setting('server_version_num')::int AS version`;
    assert.ok(server.version >= 170000 && server.version < 180000);
    for (const [code, type] of [["1300", "ASSET"], ["2100", "LIABILITY"], ["4100", "REVENUE"], ["5100", "EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, type, name: "Synthetic package account" } });
    const tag = randomUUID();
    const branch = await db.branch.create({ data: { code: tag, name: "Synthetic package branch" } });
    const other = await db.branch.create({ data: { code: randomUUID(), name: "Synthetic foreign package branch" } });
    const staff = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic package operator", passwordHash: "invalid" } });
    const customer = await db.customer.create({ data: { customerNumber: tag, fullName: "Synthetic package customer", branchId: branch.id } });
    const foreign = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Synthetic foreign package customer", branchId: other.id } });
    const suppliers = await Promise.all([0, 1].map(i => db.supplier.create({ data: { name: `Synthetic package supplier ${i}` } })));
    const user = { id: staff.id, isSuperAdmin: false, permissions: ["umrah.create", "umrah.view"], branchIds: [branch.id], defaultBranchId: branch.id } as AuthUser;
    const seq = new SequenceService(db as never), audit = new AuditService(db as never), accounting = new AccountingService(db as never, seq, audit);
    const body = { context: { manualVoucherNo: "SYN-PACKAGE" }, date: "2035-01-02", customerId: customer.id, components: [
      { kind: "HOTEL", description: "Synthetic agreed stay", qty: 2, buying: "0.10", selling: "0.20", supplierId: suppliers[0].id },
      { kind: "TICKET", description: "Synthetic fare", qty: 1, buying: "0.30", selling: "0.60", supplierId: suppliers[1].id },
    ] };
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 4 }, () => postPackageVoucher(db as never, seq, audit, accounting, user, body, key)));
    const row = results[0];
    assert.equal((await db.invoiceContext.findUniqueOrThrow({ where: { kind_sourceId: { kind: "PACKAGE", sourceId: row.id } } })).manualVoucherNo, "SYN-PACKAGE");
    assert.deepEqual(await readInvoiceContext(db as never, user, "PACKAGE", row.id), { manualVoucherNo: "SYN-PACKAGE", consultantName: null, shirkaName: null }); assert.equal(new Set(results.map(r => r.id)).size, 1);
    assert.equal((await readInvoiceContext(db as never, { ...user, id: "different-reader", permissions: ["umrah.view"] }, "PACKAGE", row.id)).manualVoucherNo, "SYN-PACKAGE");
    await assert.rejects(readInvoiceContext(db as never, { ...user, permissions: ["booking.view"] }, "PACKAGE", row.id), { status: 403 });
    assert.equal(row.net.toFixed(2), "1.00"); assert.equal(row.cost.toFixed(2), "0.50"); assert.equal(row.profit.toFixed(2), "0.50"); assert.equal(row.paid.toFixed(2), "0.00");
    assert.equal("packageSubmissionHash" in row, false);
    assert.equal((await db.umrahBooking.findUniqueOrThrow({ where: { id: row.id } })).departureDate, null);
    const journals = await db.journalEntry.findMany({ where: { sourceId: row.id, module: "umrah" }, include: { lines: true } });
    assert.equal(journals.length, 2);
    for (const journal of journals) assert.equal(journal.lines.reduce((n, l) => n.plus(l.debit).minus(l.credit), new Prisma.Decimal(0)).toFixed(2), "0.00");
    const payable = journals.find(j => j.kind === "COST")!.lines.filter(l => l.partyType === "supplier");
    assert.equal(payable.find(l => l.partyId === suppliers[0].id)?.credit.toFixed(2), "0.20");
    assert.equal(payable.find(l => l.partyId === suppliers[1].id)?.credit.toFixed(2), "0.30");
    const reports = new ReportsService(db as never, accounting);
    const firstSupplierLedger = await reports.run("supplier-ledger", { partyId: suppliers[0].id, from: "2035-01-02", to: "2035-01-02" });
    assert.equal(firstSupplierLedger.rows.at(-1)?.balance, "-0.20");
    assert.equal(firstSupplierLedger.totals.credit, "0.20");
    assert.equal((await reports.run("supplier-ledger", { partyId: suppliers[1].id, from: "2035-01-02", to: "2035-01-02" })).rows.at(-1)?.balance, "-0.30");
    assert.equal((await reports.run("customer-ledger", { partyId: customer.id, from: "2035-01-02", to: "2035-01-02" })).rows.at(-1)?.balance, "1.00");
    assert.equal((await reports.run("customer-ledger", { partyId: foreign.id, from: "2035-01-02", to: "2035-01-02" })).rows.at(-1)?.balance, "0.00");
    assert.equal((await packageSubmission(db as never, user, key)).id, row.id);
    await assert.rejects(postPackageVoucher(db as never, seq, audit, accounting, user, { ...body, notes: "changed" }, key), { status: 409 });
    await assert.rejects(packageSubmission(db as never, { ...user, branchIds: [other.id], defaultBranchId: other.id }, key));
    await assert.rejects(postPackageVoucher(db as never, seq, audit, accounting, user, { ...body, customerId: foreign.id }, randomUUID()));
    const before = { bookings: await db.umrahBooking.count(), journals: await db.journalEntry.count() };
    const fail = { log: async () => { throw new Error("Synthetic package audit failure"); } };
    await assert.rejects(postPackageVoucher(db as never, seq, fail as never, accounting, user, body, randomUUID()), /Synthetic package audit failure/);
    assert.deepEqual({ bookings: await db.umrahBooking.count(), journals: await db.journalEntry.count() }, before);
    assert.equal(await db.ticketSale.count({ where: { customerId: customer.id } }), 0);
    assert.equal(await db.hotelBooking.count({ where: { customerId: customer.id } }), 0);
  } finally { await db.$disconnect(); }
});
