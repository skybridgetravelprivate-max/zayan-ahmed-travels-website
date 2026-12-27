import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { Response } from "express";
import type { AuthUser } from "../auth/auth.types";
import { AccountingService } from "../finance/accounting.service";
import { postManualVoucher } from "../finance/manual-vouchers";
import { AuditService } from "../common/audit.service";
import { SequenceService } from "../common/sequence.service";
import { foreignLinePricing } from "../../../../packages/config/foreign-pricing.cjs";
import { ReportsService } from "./reports.service";
import { ReportsController } from "./misc.controller";

test("PG17 foreign cash/bank flows and closing-rate worksheets preserve exact quotations without posting", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const raw = process.env.ZAT_SYNTHETIC_DATABASE_URL!, url = new URL(raw);
  assert.equal(url.hostname, "127.0.0.1"); assert.equal(url.pathname, "/zat_synthetic_foreign_controls"); assert.equal(process.env.DATABASE_URL, raw);
  const db = new PrismaClient({ datasourceUrl: raw });
  try {
    const [version] = await db.$queryRaw<{ version: number }[]>`SELECT current_setting('server_version_num')::int AS version`;
    assert.ok(version.version >= 170000 && version.version < 180000);
    const branch = await db.branch.create({ data: { code: randomUUID(), name: "Synthetic foreign control branch" } });
    const staff = await db.user.create({ data: { username: randomUUID(), email: randomUUID() + "@example.invalid", fullName: "Synthetic worksheet operator", passwordHash: "invalid" } });
    const user = { id: staff.id, isSuperAdmin: true, defaultBranchId: branch.id } as AuthUser;
    const make = (code: string, type: "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE", parentId?: string) => db.chartOfAccount.create({ data: { code, name: "Synthetic " + code, type, parentId } });
    const cash = await make("1100", "ASSET"), bank = await make("1200", "ASSET"), equity = await make("3100", "EQUITY"), liability = await make("2101", "LIABILITY"), revenue = await make("4200", "REVENUE");
    const cashChild = await make("1101", "ASSET", cash.id), bankChild = await make("1201", "ASSET", bank.id);
    const audit = new AuditService(db as never), accounting = new AccountingService(db as never, new SequenceService(db as never), audit);
    const post = async (accountId: string, date: string, amount: string, roe: string, credit = false, currency = "SAR", quoted = true) => {
      const quote = foreignLinePricing({ currency, amount, roe, action: "MULTIPLY" });
      return postManualVoucher(db as never, accounting, audit, user, { date, memo: "Synthetic foreign control", lines: [
        { accountId, debit: credit ? "0" : quote.baseAmount, credit: credit ? quote.baseAmount : "0", ...(quoted ? { foreignPricing: { currency, amount, roe, action: "MULTIPLY" } } : {}) },
        { accountId: equity.id, debit: credit ? quote.baseAmount : "0", credit: credit ? "0" : quote.baseAmount },
      ] }, randomUUID());
    };
    await post(cashChild.id, "2099-01-01", "100", "2");
    await post(cashChild.id, "2099-01-01", "9", "1", false, "PKR", false);
    await post(cashChild.id, "2099-01-02", "0.01", "1.5");
    await post(cashChild.id, "2099-01-02", "777", "1", false, "USD");
    await post(cashChild.id, "2099-01-03", "11", "1", false, "PKR", false);
    await post(bankChild.id, "2099-01-02", "40", "2.5");
    const paid = await post(bankChild.id, "2099-01-03", "10", "3", true);
    await accounting.reverse(paid.id, staff.id);
    await post(liability.id, "2099-01-02", "0.01", "2", true);
    const draftQuote = foreignLinePricing({ currency: "SAR", amount: "888", roe: "1", action: "MULTIPLY" });
    await accounting.postJournal({ date: new Date("2099-01-02"), status: "DRAFT", userId: staff.id, memo: "Synthetic unposted quote", lines: [{ accountId: cashChild.id, debit: "888", credit: "0", foreignPricing: draftQuote }, { accountId: equity.id, debit: "0", credit: "888" }] });
    // Inactive historical accounts retain their immutable posted quotations.
    await db.chartOfAccount.update({ where: { id: cashChild.id }, data: { status: "INACTIVE" } });
    const reports = new ReportsService(db as never, accounting), controller = new ReportsController(db as never, reports);
    const snapshot = () => Promise.all([db.journalEntry.findMany({ orderBy: { id: "asc" }, include: { lines: { orderBy: { id: "asc" } } } }), db.auditLog.count(), db.numberSequence.findMany({ orderBy: { key: "asc" } }), db.receipt.count()]);
    const before = await snapshot(), query = { currency: "SAR", from: "2099-01-02", to: "2099-01-04" };
    const flow = await reports.run("foreign-cash-flow", query);
    assert.equal(flow.total, 3);
    assert.deepEqual(flow.rows.map(r => [r.openingNominal, r.debitNominal, r.creditNominal, r.closingNominal]), [["100.00", "0.01", "0.00", "100.01"], ["100.01", "0.00", "0.00", "100.01"], ["100.01", "0.00", "0.00", "100.01"]]);
    assert.deepEqual(flow.rows.map(r => r.excludedUnquotedLinesThroughDay), [1, 2, 2]);
    assert.ok(flow.rows.every(row => row.status === "PARTIAL_QUOTED_BASIS_REVIEW"));
    const bankFlow = await reports.run("foreign-bank-flow", query);
    assert.deepEqual(bankFlow.rows.map(r => [r.debitNominal, r.creditNominal, r.closingNominal]), [["40.00", "0.00", "40.00"], ["10.00", "10.00", "40.00"], ["0.00", "0.00", "40.00"]]);
    assert.equal((await reports.run("foreign-cash-flow", { ...query, currency: "USD" })).rows.at(-1)!.closingNominal, "777.00");
    const valueQuery = { accountId: cashChild.id, currency: "SAR", to: "2099-01-02", closingRoe: "3.5", conversion: "MULTIPLY" };
    const value = (await reports.run("foreign-valuation", valueQuery)).rows[0];
    assert.equal(value.nominalDebitMinusCredit, "100.01"); assert.equal(value.quotedCarryingPKR, "200.02"); assert.equal(value.valuedPKR, "350.04"); assert.equal(value.differenceDebitMinusCreditPKR, "150.02"); assert.equal(value.excludedUnquotedPKR, "9.00"); assert.equal(value.posted, false);
    const divided = (await reports.run("foreign-valuation", { ...valueQuery, closingRoe: "2", conversion: "DIVIDE" })).rows[0];
    assert.equal(divided.valuedPKR, "50.01"); assert.equal(divided.differenceDebitMinusCreditPKR, "-150.01");
    const credit = (await reports.run("foreign-valuation", { ...valueQuery, accountId: liability.id, closingRoe: "1.5" })).rows[0];
    assert.equal(credit.nominalDebitMinusCredit, "-0.01"); assert.equal(credit.valuedPKR, "-0.02"); assert.equal(credit.quotedCarryingPKR, "-0.02");
    const empty = (await reports.run("foreign-valuation", { ...valueQuery, currency: "GBP" })).rows[0]; assert.equal(empty.valuedPKR, "0.00");
    for (const patch of [{ currency: "PKR" }, { closingRoe: "0" }, { closingRoe: "1e2" }, { closingRoe: "1.000000001" }, { conversion: "" }, { to: "2099-02-30" }, { accountId: revenue.id }]) await assert.rejects(reports.run("foreign-valuation", { ...valueQuery, ...patch }), { status: 400 });
    await assert.rejects(reports.run("foreign-valuation", { ...valueQuery, accountId: "missing-account" }), { status: 404 });
    await assert.rejects(reports.run("foreign-bank-flow", { ...query, from: "2098-01-01" }), { status: 400 });
    await assert.rejects(reports.run("foreign-cash-flow", { ...query, from: "" }), { status: 400 });
    let csv = ""; const response = { setHeader() {}, send(value: string) { csv = value; } } as unknown as Response;
    await controller.run("foreign-valuation", { ...valueQuery, format: "csv" }, response);
    assert.match(csv, /350\.04/); assert.match(csv, /150\.02/); assert.match(csv, /PARTIAL_QUOTED_BASIS_REVIEW/);
    assert.match(valueQuery.to, /2099-01-02/); assert.match(flow.dateBasis!, /No journal is created/);
    assert.deepEqual(await snapshot(), before, "all report, validation and export paths must leave journals, audit, sequences and receipts unchanged");
  } finally { await db.$disconnect(); }
});
