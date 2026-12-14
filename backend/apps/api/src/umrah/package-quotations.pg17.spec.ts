import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";
import { postPackageVoucher, packageSubmission } from "./package-vouchers";
import { AccountingService } from "../finance/accounting.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { ReportsService } from "../reports/reports.service";
import type { AuthUser } from "../auth/auth.types";

test("PG17 quoted package units retain rounding, nominal suppliers, atomic retry and rollback", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    for (const [code, type] of [["1300", "ASSET"], ["2100", "LIABILITY"], ["4100", "REVENUE"], ["5100", "EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, type, name: "Synthetic quoted package account" } });
    const tag = randomUUID(), branch = await db.branch.create({ data: { code: tag, name: "Synthetic quoted package branch" } });
    const staff = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic package operator", passwordHash: "invalid" } });
    const customer = await db.customer.create({ data: { customerNumber: tag, fullName: "Synthetic package customer", branchId: branch.id } });
    const suppliers = await Promise.all([0,1].map(i => db.supplier.create({ data: { name: "Synthetic quote supplier " + i } })));
    const actor = { id: staff.id, isSuperAdmin: true, defaultBranchId: branch.id } as AuthUser;
    const seq = new SequenceService(db as never), audit = new AuditService(db as never), accounting = new AccountingService(db as never, seq, audit), reports = new ReportsService(db as never, accounting);
    const quote = { buying: { currency: "SAR", amount: "0.01", roe: "1.5" }, selling: { currency: "USD", amount: "0.01", roe: "1.5" } };
    const quoted = { kind: "HOTEL", description: "Synthetic whole-stay room unit", qty: 2, buying: "0.02", selling: "0.02", supplierId: suppliers[0].id, foreignPricing: quote };
    const body = { date: "2060-01-02", customerId: customer.id, components: [quoted, { kind: "TRANSPORT", description: "Synthetic native transfer", qty: 1, buying: "0.30", selling: "0.60", supplierId: suppliers[1].id }] }, key = randomUUID();
    const saved = await Promise.all(Array.from({ length: 4 }, () => postPackageVoucher(db as never, seq, audit, accounting, actor, body, key)));
    assert.equal(new Set(saved.map(row => row.id)).size, 1);
    assert.equal(saved[0].cost.toFixed(2), "0.34"); assert.equal(saved[0].net.toFixed(2), "0.64");
    assert.deepEqual((await packageSubmission(db as never, actor, key)).packageComponents, saved[0].packageComponents);
    const journals = await db.journalEntry.findMany({ where: { sourceId: saved[0].id, module: "umrah" }, include: { lines: true } });
    assert.equal(journals.length, 2);
    for (const journal of journals) { assert.equal(journal.lines.length, 6); assert.equal(journal.lines.reduce((n, line) => n.plus(line.debit).minus(line.credit), new Prisma.Decimal(0)).toFixed(2), "0.00"); }
    const q = { from: body.date, to: body.date };
    assert.equal((await reports.run("foreign-customer-ledger", { ...q, currency: "USD", partyId: customer.id })).rows.at(-1)?.balance, "0.02");
    assert.equal((await reports.run("foreign-supplier-ledger", { ...q, currency: "SAR", partyId: suppliers[0].id })).rows.at(-1)?.balance, "-0.02");
    assert.equal((await reports.run("supplier-ledger", { ...q, partyId: suppliers[1].id })).rows.at(-1)?.balance, "-0.30");
    await assert.rejects(postPackageVoucher(db as never, seq, audit, accounting, actor, { ...body, components: [{ ...quoted, foreignPricing: { ...quote, buying: { ...quote.buying, roe: "1.50000001" } } }, body.components[1]] }, key), { status: 409 });
    const otherBranch = await db.branch.create({ data: { code: randomUUID(), name: "Synthetic other package branch" } });
    await assert.rejects(packageSubmission(db as never, { ...actor, isSuperAdmin: false, permissions: ["umrah.create"], defaultBranchId: otherBranch.id, branchIds: [otherBranch.id] }, key));
    const counts = { bookings: await db.umrahBooking.count(), journals: await db.journalEntry.count(), lines: await db.journalLine.count() };
    const broken = { log: async (entry: Parameters<AuditService["log"]>[0]) => { if (entry.action === "SUBMIT_PACKAGE_VOUCHER") throw new Error("Synthetic quoted package audit failure"); return audit.log(entry); } } as AuditService;
    await assert.rejects(postPackageVoucher(db as never, seq, broken, accounting, actor, body, randomUUID()), /Synthetic quoted package audit failure/);
    assert.deepEqual({ bookings: await db.umrahBooking.count(), journals: await db.journalEntry.count(), lines: await db.journalLine.count() }, counts);
  } finally { await db.$disconnect(); }
});
