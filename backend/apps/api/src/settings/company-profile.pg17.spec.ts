import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { AuthUser } from "../auth/auth.types";
import { readCompanyProfile, saveCompanyProfile } from "./company-profile";

test("PG17 profile saves are atomic, audited, versioned and leave accounting settings and records unchanged", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_company_profile_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    assert.equal(await db.companySettings.count(), 0, "Use a dedicated empty synthetic database");
    const actor = await db.user.create({ data: { username: randomUUID(), email: randomUUID() + "@example.invalid", fullName: "Synthetic profile administrator", passwordHash: "invalid" } });
    const user = { ...actor, isSuperAdmin: true, permissions: [], roleNames: [], branchIds: [], defaultBranchId: null } as AuthUser;
    const settings = await db.companySettings.create({ data: { companyName: "Before", bankAccount: "SYN-BANK", currencyCode: "PKR", timezone: "Asia/Karachi", invoicePrefix: "SYN-INV" } });
    const q = (version: Date, changes: unknown) => ({ id: settings.id, version: version.toISOString(), changes });
    const before = await readCompanyProfile(db as never, user);
    for (const field of ["bankAccount", "currencyCode", "timezone", "invoicePrefix"]) assert.equal(field in before, false);
    const requests = await Promise.allSettled([
      saveCompanyProfile(db as never, user, q(before.updatedAt, { companyName: "Concurrent A" })),
      saveCompanyProfile(db as never, user, q(before.updatedAt, { companyName: "Concurrent B" })),
    ]);
    assert.equal(requests.filter(row => row.status === "fulfilled").length, 1);
    const failure = requests.find(row => row.status === "rejected") as PromiseRejectedResult;
    assert.equal(failure.reason.status, 409);
    assert.equal(await db.auditLog.count({ where: { action: "UPDATE_COMPANY_PROFILE" } }), 1);
    const current = await readCompanyProfile(db as never, user);
    await assert.rejects(saveCompanyProfile(db as never, user, q(before.updatedAt, { phone: "stale" })), { status: 409 });
    const saved = await saveCompanyProfile(db as never, user, q(current.updatedAt, { phone: "SYN-PHONE", email: "synthetic@example.invalid", website: "https://example.invalid", address: "First line\nSecond line" }));
    const noOp = await saveCompanyProfile(db as never, user, q(saved.updatedAt, { phone: "SYN-PHONE" }));
    assert.equal(noOp.updatedAt.getTime(), saved.updatedAt.getTime());
    assert.equal(await db.auditLog.count({ where: { action: "UPDATE_COMPANY_PROFILE" } }), 2);
    // An audit FK failure must roll back the profile change and its version.
    await assert.rejects(saveCompanyProfile(db as never, { ...user, id: "missing-synthetic-actor" }, q(saved.updatedAt, { companyName: "Must roll back" })));
    const after = await db.companySettings.findUniqueOrThrow({ where: { id: settings.id } });
    assert.equal(after.companyName, saved.companyName); assert.equal(after.updatedAt.getTime(), saved.updatedAt.getTime());
    assert.equal(after.bankAccount, "SYN-BANK"); assert.equal(after.currencyCode, "PKR"); assert.equal(after.timezone, "Asia/Karachi"); assert.equal(after.invoicePrefix, "SYN-INV");
    assert.equal(await db.journalEntry.count(), 0); assert.equal(await db.customer.count(), 0);
    await assert.rejects(readCompanyProfile(db as never, { ...user, isSuperAdmin: false }), { status: 403 });
    await db.companySettings.create({ data: { companyName: "Ambiguous duplicate" } });
    await assert.rejects(readCompanyProfile(db as never, user), { status: 409 });
  } finally { await db.$disconnect(); }
});
