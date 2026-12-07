import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { ReportsService } from "./reports.service";
import { reportCsv } from "./csv";

test("PG17 voucher activity preserves exact journal totals, boundaries and malformed history without writes", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    const account = await db.chartOfAccount.create({ data: { code: randomUUID(), name: "Synthetic activity", type: "ASSET" } });
    const create = (date: string, status: "DRAFT" | "POSTED" | "REVERSED", amounts: [string, string][], memo = "Synthetic activity") => db.journalEntry.create({ data: {
      entryNumber: randomUUID(), date: new Date(date), status, memo,
      lines: { create: amounts.map(([debit, credit]) => ({ accountId: account.id, debit, credit })) },
    } });
    const first = await create("2098-01-01T00:00:00Z", "POSTED", [["0.10", "0"], ["0.20", "0"], ["0", "0.30"]], "=Synthetic CSV text");
    const last = await create("2098-01-31T23:59:59.999Z", "REVERSED", [["90071992547409.91", "90071992547409.91"]]);
    const broken = await create("2098-01-10T00:00:00Z", "POSTED", [["0.03", "0"]]);
    const empty = await create("2098-01-11T00:00:00Z", "POSTED", []);
    await create("2097-12-31T23:59:59.999Z", "POSTED", [["5", "5"]]);
    await create("2098-02-01T00:00:00Z", "POSTED", [["6", "6"]]);
    await create("2098-01-02T00:00:00Z", "DRAFT", [["7", "7"]]);
    const reports = new ReportsService(db as never, {} as never);
    const before = await db.journalEntry.count(), q = { from: "2098-01-01", to: "2098-01-31" };
    const result = await reports.run("voucher-activity", q);
    assert.equal(result.total, 4);
    const row = result.rows.find(r => r.voucher === first.entryNumber)!;
    assert.equal(row.debit, "0.30"); assert.equal(row.credit, "0.30"); assert.equal(row.lines, "3");
    assert.equal(result.rows.find(r => r.voucher === last.entryNumber)?.credit, "90071992547409.91");
    assert.equal(result.rows.find(r => r.voucher === broken.entryNumber)?.difference, "0.03");
    assert.equal(result.rows.find(r => r.voucher === empty.entryNumber)?.lines, "0");
    assert.equal(result.check.tbBalanced, false);
    assert.equal((await reports.run("voucher-activity", { ...q, page: "2", pageSize: "3" })).rows.length, 1);
    assert.match(reportCsv(result.rows), /'=Synthetic CSV text/);
    assert.equal((await reports.run("voucher-activity", { from: "2098-03-01", to: "2098-03-01" })).total, 0);
    for (const invalid of [{}, { from: q.from }, { from: "2098-02-30", to: q.to }, { from: q.to, to: q.from }, { from: q.from, to: "2099-02-01" }]) await assert.rejects(reports.run("voucher-activity", invalid), { status: 400 });
    assert.equal(await db.journalEntry.count(), before);
  } finally { await db.$disconnect(); }
});
