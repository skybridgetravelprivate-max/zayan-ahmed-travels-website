import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { postManualVoucher, postBankVoucher } from "./manual-vouchers";
import { AccountingService } from "./accounting.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { ReportsService } from "../reports/reports.service";
import type { AuthUser } from "../auth/auth.types";

test("PG17 nominal foreign journals preserve currency, opening, receipts, reversals and atomic retries", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!); assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    const tag = randomUUID(), branch = await db.branch.create({ data: { code: tag, name: "Synthetic foreign journal branch" } });
    const staff = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic foreign operator", passwordHash: "invalid" } });
    const user = { id: staff.id, isSuperAdmin: true, defaultBranchId: branch.id } as AuthUser;
    const ar = await db.chartOfAccount.upsert({ where: { code: "1300" }, update: {}, create: { code: "1300", name: "Synthetic foreign receivables", type: "ASSET" } });
    await db.chartOfAccount.upsert({ where: { code: "1200" }, update: {}, create: { code: "1200", name: "Synthetic foreign bank", type: "ASSET" } });
    const rev = await db.chartOfAccount.create({ data: { code: "FQR-" + tag, name: "Synthetic foreign revenue", type: "REVENUE" } });
    const customer = await db.customer.create({ data: { customerNumber: tag, fullName: "Synthetic foreign customer", branchId: branch.id } });
    const foreignBranch = await db.branch.create({ data: { code: randomUUID(), name: "Synthetic other branch" } });
    const other = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Synthetic other customer", branchId: foreignBranch.id } });
    const audit = new AuditService(db as never), seq = new SequenceService(db as never), accounting = new AccountingService(db as never, seq, audit), reports = new ReportsService(db as never, accounting);
    const sar = { currency: "SAR", amount: "100", roe: "75.1234", action: "MULTIPLY" };
    const opening = { date: "2001-01-01", memo: "Synthetic nominal opening sale", lines: [{ accountId: ar.id, partyType: "customer", partyId: customer.id, debit: "7512.34", credit: "0", foreignPricing: sar }, { accountId: rev.id, debit: "0", credit: "7512.34", foreignPricing: sar }] };
    await postManualVoucher(db as never, accounting, audit, user, opening, randomUUID());
    const receipt = { date: "2001-01-02", memo: "Synthetic nominal bank receipt", lines: [{ accountId: ar.id, partyType: "customer", partyId: customer.id, debit: "0", credit: "3004.94", foreignPricing: { ...sar, amount: "40" } }] }, key = randomUUID();
    const saved = await Promise.all(Array.from({ length: 4 }, () => postBankVoucher(db as never, accounting, audit, user, receipt, key)));
    assert.equal(new Set(saved.map(row => row.id)).size, 1);
    assert.equal(saved[0].lines.length, 2);
    assert.ok(saved[0].lines.every(line => (line.foreignPricing as { amount: string }).amount === "40.00"));
    await assert.rejects(postBankVoucher(db as never, accounting, audit, user, { ...receipt, lines: [{ ...receipt.lines[0], foreignPricing: { ...sar, amount: "40", roe: "75.12339999" } }] }, key), { status: 409 });
    // Other currency and unquoted PKR activity cannot be silently treated as SAR.
    for (const quoted of [true, false]) await postManualVoucher(db as never, accounting, audit, user, { date: "2001-01-03", memo: "Synthetic distinct basis", lines: [{ accountId: ar.id, partyType: "customer", partyId: customer.id, debit: "5.00", credit: "0", ...(quoted ? { foreignPricing: { currency: "USD", amount: "5", roe: "1", action: "MULTIPLY" } } : {}) }, { accountId: rev.id, debit: "0", credit: "5.00", ...(quoted ? { foreignPricing: { currency: "USD", amount: "5", roe: "1", action: "MULTIPLY" } } : {}) }] }, randomUUID());
    const q = { currency: "SAR", partyId: customer.id, from: "2001-01-02", to: "2001-01-31" };
    const ledger = await reports.run("foreign-customer-ledger", q);
    assert.equal(ledger.rows[0].balance, "100.00"); assert.equal(ledger.rows.at(-1)?.balance, "60.00");
    assert.ok(ledger.rows.every(row => row.currency === "SAR")); assert.equal(ledger.rows[1].credit, "40.00");
    const usd = await reports.run("foreign-customer-ledger", { ...q, currency: "USD" }); assert.equal(usd.rows.at(-1)?.balance, "5.00");
    const trial = await reports.run("foreign-trial-balance", { ...q, from: "2001-01-01" }); assert.equal(trial.rows.find(row => String(row.account).startsWith(rev.code))?.closing, "-100.00");
    const profit = await reports.run("foreign-profit-loss", { ...q, from: "2001-01-01" }); assert.equal(profit.rows.find(row => String(row.account).startsWith(rev.code))?.income, "100.00");
    const noWrites = await db.journalEntry.count(); await reports.run("foreign-account-ledger", { ...q, accountId: ar.id }); assert.equal(await db.journalEntry.count(), noWrites);
    const before = { journals: await db.journalEntry.count(), lines: await db.journalLine.count() };
    await assert.rejects(postBankVoucher(db as never, accounting, audit, user, { ...receipt, lines: [{ ...receipt.lines[0], partyId: other.id }] }, randomUUID()), { status: 404 });
    const broken = { log: async (entry: Parameters<AuditService["log"]>[0]) => { if (entry.action === "SUBMIT_VOUCHER") throw new Error("Synthetic foreign audit failure"); return audit.log(entry); } } as AuditService;
    await assert.rejects(postBankVoucher(db as never, accounting, broken, user, receipt, randomUUID()), /Synthetic foreign audit failure/);
    assert.deepEqual({ journals: await db.journalEntry.count(), lines: await db.journalLine.count() }, before);
    await assert.rejects(db.journalLine.update({ where: { id: saved[0].lines[0].id }, data: { foreignPricing: {} } }));
    const reversed = await accounting.reverse(saved[0].id, user.id); assert.ok(reversed.lines.every(line => (line.foreignPricing as { amount: string }).amount === "40.00"));
    const today = new Date().toISOString().slice(0,10);
    const after = await reports.run("foreign-customer-ledger", { ...q, from: today, to: today }); assert.equal(after.rows[0].balance, "60.00"); assert.equal(after.rows.at(-1)?.balance, "100.00");
    // Reversing a future quotation cannot create a nominal credit before its original debit.
    const future = await postManualVoucher(db as never, accounting, audit, user, { ...opening, date: "2098-01-01", lines: opening.lines.map(line => ({ ...line, debit: line.debit === "0" ? "0" : "6.00", credit: line.credit === "0" ? "0" : "6.00", foreignPricing: { currency: "SAR", amount: "3", roe: "2", action: "MULTIPLY" } })) }, randomUUID());
    const futureOffset = await accounting.reverse(future.id, user.id);
    assert.equal(futureOffset.date.toISOString(), "2098-01-01T00:00:00.000Z");
    assert.ok(futureOffset.lines.every(line => (line.foreignPricing as { amount: string }).amount === "3.00"));
    const unchanged = await reports.run("foreign-customer-ledger", { ...q, from: today, to: today });
    assert.deepEqual(unchanged.rows, after.rows);
    const futureLedger = await reports.run("foreign-customer-ledger", { ...q, from: "2098-01-01", to: "2098-01-01" });
    assert.equal(futureLedger.rows.at(-1)?.balance, "100.00");
  } finally { await db.$disconnect(); }
});
