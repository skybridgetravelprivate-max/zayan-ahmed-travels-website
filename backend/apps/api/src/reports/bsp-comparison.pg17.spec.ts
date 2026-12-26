import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { Response } from "express";
import { compareBspStatement } from "../../../../../src/lib/bsp-statement.cjs";
import { ReportsService } from "./reports.service";
import { ReportsController } from "./misc.controller";

test("PG17 statement comparison consumes the complete controller CSV and never changes posted records", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const raw = process.env.ZAT_SYNTHETIC_DATABASE_URL!;
  const url = new URL(raw);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/zat_synthetic_party_reports_20261221");
  assert.equal(process.env.DATABASE_URL, raw);
  const db = new PrismaClient({ datasourceUrl: raw });
  try {
    const [version] = await db.$queryRaw<{ version: number }[]>`SELECT current_setting('server_version_num')::int AS version`;
    assert.ok(version.version >= 170000 && version.version < 180000);
    const customer = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Synthetic BSP customer" } });
    const branch = await db.branch.create({ data: { code: randomUUID(), name: "Synthetic BSP branch" } });
    const account = await db.chartOfAccount.upsert({ where: { code: "1300" }, update: {}, create: { code: "1300", name: "Synthetic AR", type: "ASSET" } });
    const revenue = await db.chartOfAccount.upsert({ where: { code: "4200" }, update: {}, create: { code: "4200", name: "Synthetic revenue", type: "REVENUE" } });
    for (let i = 0; i < 55; i++) {
      const ticket = await db.ticketSale.create({ data: { ticketNumber: String(9870000000000n + BigInt(i)), branchId: branch.id, customerId: customer.id, status: i === 54 ? "REFUNDED" : "ISSUED", cost: "0.10", net: "0.20", currency: "PKR" } });
      for (let sale = 0; sale < 2; sale++) await db.journalEntry.create({ data: { entryNumber: randomUUID(), date: new Date("2097-01-01T00:00:00Z"), status: "POSTED", module: "ticket", sourceId: ticket.id, kind: "SALE", lines: { create: [{ accountId: account.id, debit: "0.20", credit: "0" }, { accountId: revenue.id, debit: "0", credit: "0.20" }] } } });
    }
    const reports = new ReportsService(db as never, {} as never), controller = new ReportsController(db as never, reports);
    const query = { from: "2097-01-01", to: "2097-01-01" };
    const snapshot = () => Promise.all([db.ticketSale.findMany({ where: { branchId: branch.id }, orderBy: { id: "asc" } }), db.journalEntry.count(), db.journalLine.count(), db.receipt.count(), db.auditLog.count()]);
    const before = await snapshot();
    assert.equal((await reports.run("gds-tickets", query)).rows.length, 50);
    let csv = "";
    const response = { setHeader() {}, send(value: string) { csv = value; } } as unknown as Response;
    await controller.run("gds-tickets", { ...query, format: "csv", page: "99", pageSize: "1" }, response);
    const statement = "ticket,currency,buying\n" + Array.from({ length: 55 }, (_, i) => `${9870000000000n + BigInt(i)},PKR,${i === 53 ? "0.11" : "0.10"}`).join("\n");
    const rows = compareBspStatement(statement, csv);
    assert.equal(rows.length, 55);
    assert.equal(rows.filter(row => row.status === "MATCHED").length, 53);
    assert.equal(rows.find(row => row.ticket === "9870000000053")!.difference, "0.01");
    assert.equal(rows.find(row => row.ticket === "9870000000054")!.status, "CRM_STATUS_REVIEW");
    assert.ok(rows.every(row => row.crmRows === 1), "multiple sale journals must not duplicate tickets");
    assert.deepEqual(await snapshot(), before);
  } finally { await db.$disconnect(); }
});
