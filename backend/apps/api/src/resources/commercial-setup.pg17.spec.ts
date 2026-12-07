import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { ResourcesService } from "./resources.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import type { AuthUser } from "../auth/auth.types";
import { postServiceVoucher } from "../finance/service-vouchers";
import { readInvoiceContext } from "../finance/invoice-context";
import { AccountingService } from "../finance/accounting.service";
import { ManagementService } from "../management/management.service";

test("PG17 consultant and Shirka setup uses audited private administration without relabeling existing accounts", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    const actor = await db.user.create({ data: { username: randomUUID(), email: randomUUID() + "@example.invalid", fullName: "Synthetic setup administrator", passwordHash: "invalid" } });
    const owner: AuthUser = { ...actor, permissions: [], roleNames: [], branchIds: [], defaultBranchId: null, isSuperAdmin: true };
    const staff: AuthUser = { ...owner, isSuperAdmin: false, permissions: ["settings.view", "settings.create", "settings.edit", "settings.delete"] };
    const resources = new ResourcesService(db as never, new SequenceService(db as never), new AuditService(db as never));
    const agents = await db.agent.count(), journals = await db.journalEntry.count();
    for (const resource of ["consultants", "shirka"]) {
      const row = await resources.create(resource, owner, { name: "Synthetic " + resource, phone: "SYN-PHONE", email: "synthetic@example.invalid" }) as { id: string; code: string; name: string };
      assert.match(row.code, resource === "consultants" ? /^ZAT-CON-/ : /^ZAT-SH-/);
      assert.equal((await resources.list(resource, owner, { q: row.name })).data.length, 1);
      await assert.rejects(resources.list(resource, staff, {}), { status: 403 });
      await assert.rejects(resources.get(resource, row.id, staff), { status: 403 });
      await assert.rejects(resources.create(resource, staff, { name: "Denied" }), { status: 403 });
      await assert.rejects(resources.update(resource, row.id, staff, { name: "Denied" }), { status: 403 });
      await resources.update(resource, row.id, owner, { name: row.name + " updated", status: "INACTIVE" });
      await resources.remove(resource, row.id, owner);
      assert.equal((await resources.list(resource, owner, { q: row.name })).data.length, 0);
    }
    assert.equal(await db.agent.count(), agents); assert.equal(await db.journalEntry.count(), journals);
    const security = await db.$queryRaw<{ private: boolean }[]>`SELECT c.relrowsecurity AND NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants g WHERE g.table_name=c.relname AND g.grantee IN ('PUBLIC','anon','authenticated','service_role')) AS private FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('Consultant','Shirka')`;
    assert.equal(security.length, 2); assert.ok(security.every(row => row.private));
  } finally { await db.$disconnect(); }
});

test("PG17 commercial references are atomic with invoice posting, private and stable across retries/master renames", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    for (const [code, type] of [["1300", "ASSET"], ["2100", "LIABILITY"], ["4500", "REVENUE"], ["4600", "REVENUE"], ["5100", "EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, name: "Synthetic commercial account", type } });
    const tag = randomUUID();
    const actor = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic commercial operator", passwordHash: "invalid" } });
    const branch = await db.branch.create({ data: { code: tag, name: "Synthetic commercial branch" } });
    const customer = await db.customer.create({ data: { customerNumber: tag, fullName: "Synthetic commercial customer", branchId: branch.id } });
    const consultant = await db.consultant.create({ data: { code: tag, name: "Original consultant", phone: "PRIVATE PHONE" } });
    const shirka = await db.shirka.create({ data: { code: tag, name: "Original Shirka", email: "private@example.invalid" } });
    const owner: AuthUser = { ...actor, isSuperAdmin: true, permissions: [], roleNames: [], branchIds: [branch.id], defaultBranchId: branch.id };
    const seq = new SequenceService(db as never), audit = new AuditService(db as never), accounting = new AccountingService(db as never, seq, audit);
    const management = new ManagementService(db as never, seq);
    const creator = { ...owner, isSuperAdmin: false, permissions: ["ticket.create"] };
    for (const resource of ["consultants", "shirka"]) {
      const options = await management.options(creator, resource, "Original");
      assert.equal(options.data.length, 1); assert.deepEqual(Object.keys(options.data[0]).sort(), ["id", "name"]);
      await assert.rejects(management.options({ ...creator, permissions: [] }, resource), { status: 403 });
    }
    const context = { manualVoucherNo: "MANUAL-42", consultantId: consultant.id, shirkaId: shirka.id };
    const body = { date: "2035-01-02", customerId: customer.id, context, lines: [{ description: "Synthetic commercial service", qty: 1, unitPrice: "0.31", cost: "0" }] };
    const key = randomUUID();
    const invoices = await Promise.all(Array.from({ length: 4 }, () => postServiceVoucher(db as never, seq, accounting, audit, owner, body, key)));
    const id = invoices[0].id;
    assert.equal(new Set(invoices.map(row => row.id)).size, 1);
    assert.equal(await db.invoiceContext.count({ where: { sourceId: id } }), 1);
    assert.equal(await db.journalEntry.count({ where: { sourceId: id } }), 1);
    await assert.rejects(postServiceVoucher(db as never, seq, accounting, audit, owner, { ...body, context: { ...context, manualVoucherNo: "CHANGED" } }, key), { status: 409 });
    await db.consultant.update({ where: { id: consultant.id }, data: { name: "Renamed consultant" } });
    assert.deepEqual(await readInvoiceContext(db as never, owner, "GENERAL", id), { manualVoucherNo: "MANUAL-42", consultantName: "Original consultant", shirkaName: "Original Shirka" });
    await assert.rejects(readInvoiceContext(db as never, { ...owner, isSuperAdmin: false, permissions: ["account.view"] }, "GENERAL", id), { status: 403 });
    const visaBody = { ...body, lines: [{ ...body.lines[0], visaDetails: { fullName: "Synthetic visa passenger", passportNo: "SYNTHETIC42", country: "Synthetic country" } }] };
    const visa = await postServiceVoucher(db as never, seq, accounting, audit, owner, visaBody, randomUUID(), "VISA");
    assert.deepEqual(await readInvoiceContext(db as never, owner, "VISA", visa.id), { manualVoucherNo: "MANUAL-42", consultantName: "Renamed consultant", shirkaName: "Original Shirka" });
    await assert.rejects(readInvoiceContext(db as never, owner, "GENERAL", visa.id), { status: 404 });
    const before = { invoices: await db.serviceInvoice.count(), contexts: await db.invoiceContext.count(), journals: await db.journalEntry.count() };
    const failure = { log: async () => { throw new Error("Synthetic commercial audit failure"); } } as unknown as AuditService;
    await assert.rejects(postServiceVoucher(db as never, seq, accounting, failure, owner, body, randomUUID()), /Synthetic commercial audit failure/);
    await db.shirka.update({ where: { id: shirka.id }, data: { status: "INACTIVE" } });
    await assert.rejects(postServiceVoucher(db as never, seq, accounting, audit, owner, body, randomUUID()), { status: 404 });
    assert.deepEqual({ invoices: await db.serviceInvoice.count(), contexts: await db.invoiceContext.count(), journals: await db.journalEntry.count() }, before);
    // Historical retries return the posted document even after its referenced master is archived.
    assert.equal((await postServiceVoucher(db as never, seq, accounting, audit, owner, body, key)).id, id);
    const security = await db.$queryRaw<{ private: boolean }[]>`SELECT c.relrowsecurity AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a LEFT JOIN pg_roles r ON r.oid=a.grantee WHERE a.grantee=0 OR r.rolname IN ('anon','authenticated','service_role')) AS private FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='InvoiceContext'`;
    assert.equal(security.length, 1); assert.equal(security[0].private, true);
  } finally { await db.$disconnect(); }
});
