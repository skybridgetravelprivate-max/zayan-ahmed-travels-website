import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { AccountingService } from "../finance/accounting.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { ReportsService } from "./reports.service";
import { reportCsv } from "./csv";

test("PG17 monthly P/L preserves exact signed activity, reversals, empty months and UTC boundaries", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    const tag = randomUUID();
    const staff = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic monthly reporter", passwordHash: "invalid" } });
    const account = (type: "ASSET" | "REVENUE" | "EXPENSE") => db.chartOfAccount.create({ data: { code: type + tag, name: "Synthetic monthly " + type, type } });
    const cash = await account("ASSET"), revenue = await account("REVENUE"), expense = await account("EXPENSE");
    const audit = new AuditService(db as never), seq = new SequenceService(db as never), accounting = new AccountingService(db as never, seq, audit), reports = new ReportsService(db as never, accounting);
    const post = (date: string, debit: string, credit: string, amount: string, status: "DRAFT" | "POSTED" = "POSTED") => accounting.postJournal({ userId: staff.id, date: new Date(date), status, lines: [{ accountId: debit, debit: amount, credit: "0" }, { accountId: credit, debit: "0", credit: amount }] });
    await post("2095-12-31T23:59:59.999Z", cash.id, revenue.id, "88");
    await post("2096-01-01T00:00:00.000Z", cash.id, revenue.id, "0.31");
    await post("2096-01-31T23:59:59.999Z", expense.id, cash.id, "0.12");
    const original = await post("2096-01-20T12:00:00Z", cash.id, revenue.id, "0.10");
    await db.journalEntry.update({ where: { id: original.id }, data: { status: "REVERSED" } });
    await post("2096-02-01T00:00:00Z", revenue.id, cash.id, "0.10");
    await post("2096-02-29T23:59:59.999Z", revenue.id, cash.id, "0.03");
    await post("2096-02-29T23:59:59.999Z", cash.id, expense.id, "0.02");
    await post("2096-02-10T12:00:00Z", cash.id, revenue.id, "99", "DRAFT");
    await post("2096-04-01T00:00:00Z", cash.id, revenue.id, "90071992547409.91");
    await db.chartOfAccount.update({ where: { id: revenue.id }, data: { status: "INACTIVE", deletedAt: new Date() } });
    const before = await db.journalEntry.count();
    const query = { from: "2096-01-01", to: "2096-03-31" }, result = await reports.run("monthly-profit-loss", query);
    const amount = (month: string, label: string) => result.rows.find(row => row.month === month && row.section === "SUMMARY" && row.account === label)?.amount;
    assert.equal(amount("2096-01", "Income"), "0.41"); assert.equal(amount("2096-01", "Expenses"), "0.12"); assert.equal(amount("2096-01", "Net result"), "0.29");
    assert.equal(amount("2096-02", "Income"), "-0.13"); assert.equal(amount("2096-02", "Expenses"), "-0.02"); assert.equal(amount("2096-02", "Net result"), "-0.11");
    assert.equal(amount("2096-03", "Net result"), "0.00");
    assert.equal(result.totals.sale, "0.00");
    const big = await reports.run("monthly-profit-loss", { from: "2096-04-01", to: "2096-04-30" });
    assert.equal(big.rows.find(row => row.account === "Net result")?.amount, "90071992547409.91");
    const csv = reportCsv((await reports.run("monthly-profit-loss", { ...query, format: "csv" })).rows);
    assert.match(csv, /2096-02/); assert.match(csv, /-0.13/); assert.match(result.dateBasis!, /closing journals/);
    for (const bad of [{}, { from: "2096-01-02", to: "2096-03-31" }, { from: "2096-01-01", to: "2096-02-28" }, { from: "2096-01-01", to: "2098-01-31" }, { from: "2096-03-01", to: "2096-01-31" }]) await assert.rejects(reports.run("monthly-profit-loss", bad), { status: 400 });
    assert.equal(await db.journalEntry.count(), before);
  } finally { await db.$disconnect(); }
});
