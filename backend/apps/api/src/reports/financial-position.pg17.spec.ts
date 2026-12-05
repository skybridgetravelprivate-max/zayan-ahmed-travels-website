import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { AccountingService } from "../finance/accounting.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { ReportsService } from "./reports.service";
import { reportCsv } from "./csv";

test("PG17 financial position and daily control flows reconcile exact posted/reversed ledger", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    const [version] = await db.$queryRaw<{ version: number }[]>`SELECT current_setting('server_version_num')::int AS version`;
    assert.ok(version.version >= 170000 && version.version < 180000);
    const tag = randomUUID();
    const staff = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic financial reporter", passwordHash: "invalid" } });
    const cash = await db.chartOfAccount.upsert({ where: { code: "1100" }, update: {}, create: { code: "1100", name: "Synthetic cash control", type: "ASSET" } });
    const bank = await db.chartOfAccount.upsert({ where: { code: "1200" }, update: {}, create: { code: "1200", name: "Synthetic bank control", type: "ASSET" } });
    const account = (suffix: string, type: "ASSET" | "EQUITY" | "LIABILITY" | "REVENUE" | "EXPENSE", parentId?: string) => db.chartOfAccount.create({ data: { code: suffix + tag, name: "Synthetic " + suffix, type, parentId } });
    const childCash = await account("C-", "ASSET", cash.id), childBank = await account("B-", "ASSET", bank.id);
    const equity = await account("E-", "EQUITY"), revenue = await account("R-", "REVENUE"), expense = await account("X-", "EXPENSE"), liability = await account("L-", "LIABILITY");
    const audit = new AuditService(db as never), seq = new SequenceService(db as never), accounting = new AccountingService(db as never, seq, audit), reports = new ReportsService(db as never, accounting);
    const window = { from: "2100-01-02", to: "2100-01-03" };
    const cashBaseline = (await reports.run("daily-cash-flow", window)).rows[0].openingBalance;
    const bankBaseline = (await reports.run("daily-bank-flow", window)).rows[0].openingBalance;
    const before = await reports.run("balance-sheet", { to: window.to });
    const summary = (rows: Record<string, unknown>[], label: string) => String(rows.find(row => row.section === "SUMMARY" && row.account === label)?.amount);
    const post = (date: string, debitId: string, creditId: string, amount: string, status: "DRAFT" | "POSTED" = "POSTED") => accounting.postJournal({ userId: staff.id, date: new Date(date), memo: "Synthetic financial boundaries", status, lines: [{ accountId: debitId, debit: amount, credit: 0 }, { accountId: creditId, debit: 0, credit: amount }] });
    await post("2100-01-01T23:59:59.999Z", childCash.id, equity.id, "0.10");
    await post("2100-01-02T00:00:00.000Z", childCash.id, revenue.id, "0.20");
    await post("2100-01-02T12:00:00.000Z", childBank.id, childCash.id, "0.05");
    await post("2100-01-02T23:59:59.999Z", expense.id, childBank.id, "0.02");
    await post("2100-01-02T13:00:00.000Z", childCash.id, liability.id, "0.04");
    const original = await post("2100-01-02T14:00:00.000Z", childCash.id, revenue.id, "0.07");
    await db.journalEntry.update({ where: { id: original.id }, data: { status: "REVERSED" } });
    await post("2100-01-02T15:00:00.000Z", revenue.id, childCash.id, "0.07");
    await post("2100-01-02T16:00:00.000Z", childCash.id, equity.id, "99.00", "DRAFT");
    await post("2100-01-04T00:00:00.000Z", childCash.id, equity.id, "100.00");
    // Reporting retains already-posted history even after an account is archived.
    await db.chartOfAccount.update({ where: { id: childCash.id }, data: { status: "INACTIVE", deletedAt: new Date() } });
    const journalCount = await db.journalEntry.count();
    const flow = await reports.run("daily-cash-flow", window);
    assert.equal(flow.rows.length, 2);
    assert.equal(flow.rows[0].openingBalance, new Prisma.Decimal(String(cashBaseline)).plus("0.10").toFixed(2));
    assert.equal(flow.rows[0].debit, "0.31"); assert.equal(flow.rows[0].credit, "0.12");
    assert.equal(flow.rows[0].closingBalance, new Prisma.Decimal(String(cashBaseline)).plus("0.29").toFixed(2));
    assert.equal(flow.rows[1].dateUTC, "2100-01-03"); assert.equal(flow.rows[1].debit, "0.00"); assert.equal(flow.rows[1].credit, "0.00");
    assert.equal(flow.rows[1].openingBalance, flow.rows[0].closingBalance); assert.equal(flow.rows[1].closingBalance, flow.rows[0].closingBalance);
    const bankFlow = await reports.run("daily-bank-flow", window);
    assert.equal(bankFlow.rows[0].debit, "0.05"); assert.equal(bankFlow.rows[0].credit, "0.02");
    assert.equal(bankFlow.rows[1].closingBalance, new Prisma.Decimal(String(bankBaseline)).plus("0.03").toFixed(2));
    const sheet = await reports.run("balance-sheet", { to: window.to });
    assert.equal(sheet.rows.find(row => row.account === `${childCash.code} ${childCash.name}`)?.amount, "0.29");
    for (const [label, delta] of [["Total assets", "0.32"], ["Total liabilities", "0.04"], ["Recorded equity", "0.10"], ["Unclosed income less expenses", "0.18"]]) {
      assert.equal(new Prisma.Decimal(summary(sheet.rows, label)).minus(summary(before.rows, label)).toFixed(2), delta);
    }
    assert.equal(summary(sheet.rows, "Difference"), summary(before.rows, "Difference"));
    const csv = reportCsv((await reports.run("daily-cash-flow", { ...window, format: "csv" })).rows);
    assert.match(csv, /openingBalance/); assert.match(csv, /2100-01-03/); assert.match(csv, /0\.31/);
    await assert.rejects(reports.run("daily-cash-flow", {}), { status: 400 });
    await assert.rejects(reports.run("daily-bank-flow", { from: "2100-01-01", to: "2101-01-02" }), { status: 400 });
    await assert.rejects(reports.run("balance-sheet", {}), { status: 400 });
    // Queries are read-only, including CSV and summary output.
    assert.equal(await db.journalEntry.count(), journalCount);
    // A legacy/imported one-sided entry must be reported, never silently balanced.
    await db.journalEntry.create({ data: { entryNumber: "SYN-UNBALANCED-" + tag, date: new Date("2100-01-03T12:00:00.000Z"), status: "POSTED", memo: "Synthetic malformed legacy journal", lines: { create: { accountId: childBank.id, debit: "0.03", credit: "0" } } } });
    const unbalanced = await reports.run("balance-sheet", { to: window.to });
    assert.equal(unbalanced.check.positionBalanced, false);
    assert.equal(unbalanced.check.positionDifference, new Prisma.Decimal(summary(sheet.rows, "Difference")).plus("0.03").toFixed(2));
  } finally { await db.$disconnect(); }
});
