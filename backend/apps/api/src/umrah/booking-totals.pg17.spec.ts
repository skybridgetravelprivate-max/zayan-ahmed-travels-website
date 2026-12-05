import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";
import { UmrahOpsService } from "./umrah-ops.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { AccountingService } from "../finance/accounting.service";
import type { AuthUser } from "../auth/auth.types";

test("PG17 booking persistence, immutable edits and journals retain large exact cents", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1");
  assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    const [server] = await db.$queryRaw<{ version: number }[]>`SELECT current_setting('server_version_num')::int AS version`;
    assert.ok(server.version >= 170000 && server.version < 180000);
    for (const [code, type] of [["1300", "ASSET"], ["2100", "LIABILITY"], ["4100", "REVENUE"], ["5100", "EXPENSE"]] as const)
      await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, type, name: "Synthetic exact booking account" } });
    const tag = randomUUID();
    const branch = await db.branch.create({ data: { code: tag, name: "Synthetic exact booking branch" } });
    const staff = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic booking operator", passwordHash: "invalid" } });
    const customer = await db.customer.create({ data: { customerNumber: tag, fullName: "Synthetic booking customer", branchId: branch.id } });
    const user = { id: staff.id, isSuperAdmin: true, branchIds: [branch.id], defaultBranchId: branch.id } as AuthUser;
    const seq = new SequenceService(db as never), audit = new AuditService(db as never), accounting = new AccountingService(db as never, seq, audit);
    const service = new UmrahOpsService(db as never, seq, audit, accounting);
    const row = await service.save(user, { customerId: customer.id, sellingPrice: "900719925474099.99", cost: "900719925474099.98", paid: 0 }, undefined, randomUUID());
    assert.equal(row.net.toFixed(2), "900719925474099.99");
    assert.equal(row.cost.toFixed(2), "900719925474099.98");
    assert.equal(row.profit.toFixed(2), "0.01");
    const journals = await db.journalEntry.findMany({ where: { module: "umrah", sourceId: row.id }, include: { lines: true } });
    assert.equal(journals.length, 2);
    for (const journal of journals) {
      const expected = journal.kind === "SALE" ? row.net : row.cost;
      assert.equal(journal.lines.reduce((n, l) => n.plus(l.debit), new Prisma.Decimal(0)).toFixed(2), expected.toFixed(2));
      assert.equal(journal.lines.reduce((n, l) => n.plus(l.debit).minus(l.credit), new Prisma.Decimal(0)).toFixed(2), "0.00");
    }
    const edited = await service.save(user, { id: row.id, notes: "Synthetic notes only" });
    assert.equal(edited.net.toFixed(2), row.net.toFixed(2));
    await assert.rejects(service.save(user, { id: row.id, sellingPrice: "900719925474099.98" }), { status: 403 });
    assert.equal(await db.journalEntry.count({ where: { module: "umrah", sourceId: row.id } }), 2);
  } finally { await db.$disconnect(); }
});
