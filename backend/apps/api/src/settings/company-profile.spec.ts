import assert from "node:assert/strict";
import test from "node:test";
import { parseCompanyProfile, readCompanyProfile, saveCompanyProfile } from "./company-profile";
import type { AuthUser } from "../auth/auth.types";

const owner = { id: "synthetic", isSuperAdmin: true, permissions: [] } as unknown as AuthUser;
const input = (changes: unknown = { companyName: "Synthetic company" }) => ({ id: "company-1", version: "2098-01-01T00:00:00.000Z", changes });

test("profile parser limits changes to validated branding and contact fields", () => {
  assert.deepEqual(parseCompanyProfile(input({ companyName: "  Synthetic  ", phone: "", address: "Line one\nLine two", website: "https://example.invalid", email: "qa@example.invalid" })).changes,
    { companyName: "Synthetic", phone: null, address: "Line one\nLine two", website: "https://example.invalid", email: "qa@example.invalid" });
  assert.throws(() => parseCompanyProfile(input({ country: null })), { status: 400 });
  assert.throws(() => parseCompanyProfile(input({ country: " " })), { status: 400 });
  for (const body of [null, [], {}, { ...input(), id: "../company" }, { ...input(), version: "2098-02-30T00:00:00.000Z" }, { ...input(), unexpected: true }, input({}), input({ currencyCode: "SAR" }), input({ timezone: "UTC" }), input({ bankAccount: "denied" }), input({ companyName: null }), input({ companyName: " " }), input({ phone: 123 }), input({ phone: "phone\r\ninjected" }), input({ email: "invalid" }), input({ website: "javascript:alert(1)" }), input({ website: "https://user:secret@example.invalid" }), input({ terms: "x".repeat(4001) }), input({ address: "NUL\0text" })]) {
    assert.throws(() => parseCompanyProfile(body), { status: 400 });
  }
});

test("profile permissions and invalid bodies fail before accessing the database", async () => {
  const denied = { ...owner, isSuperAdmin: false, permissions: ["settings.view"] };
  await assert.rejects(readCompanyProfile({} as never, denied), { status: 403 });
  await assert.rejects(saveCompanyProfile({} as never, denied, input()), { status: 403 });
  await assert.rejects(saveCompanyProfile({} as never, owner, input({ currencyCode: "SAR" })), { status: 400 });
});

test("profile read uses an explicit projection and rejects missing or ambiguous company settings", async () => {
  let query: { select: Record<string, unknown> } | undefined;
  for (const rows of [[], [{ id: "a" }, { id: "b" }]]) {
    await assert.rejects(readCompanyProfile({ companySettings: { findMany: async (q: typeof query) => { query = q; return rows; } } } as never, owner), { status: rows.length ? 409 : 404 });
  }
  assert.ok(query?.select.companyName);
  for (const field of ["bankAccount", "iban", "currencyCode", "timezone", "invoicePrefix"]) assert.equal(query?.select[field], undefined);
});

test("unchanged profile saves do not add audit entries; stale versions cannot overwrite", async () => {
  const row = { id: "company-1", updatedAt: new Date(input().version), companyName: "Synthetic company" };
  const tx = { companySettings: { findMany: async () => [row] } };
  const db = { $transaction: (run: (value: unknown) => unknown) => run(tx) };
  assert.deepEqual(await saveCompanyProfile(db as never, owner, input()), row);
  await assert.rejects(saveCompanyProfile(db as never, owner, { ...input(), version: "2098-01-02T00:00:00.000Z" }), { status: 409 });
  const conflict = { $transaction: async () => { throw { code: "P2034" }; } };
  await assert.rejects(saveCompanyProfile(conflict as never, owner, input()), { status: 409 });
});

test("profile changes use a version predicate and audit on the same transaction", async () => {
  const before = { id: "company-1", updatedAt: new Date(input().version), companyName: "Before" };
  let write: unknown, audit: unknown, isolation: unknown;
  const tx = { companySettings: { findMany: async () => [before], updateMany: async (q: unknown) => { write = q; return { count: 1 }; } }, auditLog: { create: async (q: unknown) => { audit = q; } } };
  const db = { $transaction: async (run: (value: unknown) => unknown, options: unknown) => { isolation = options; return run(tx); } };
  const result = await saveCompanyProfile(db as never, owner, input());
  assert.equal(result.companyName, "Synthetic company"); assert.ok(result.updatedAt > before.updatedAt);
  assert.deepEqual((write as { where: unknown }).where, { id: before.id, updatedAt: before.updatedAt });
  assert.equal((audit as { data: { action: string; userId: string } }).data.action, "UPDATE_COMPANY_PROFILE");
  assert.equal((audit as { data: { action: string; userId: string } }).data.userId, owner.id);
  assert.deepEqual(isolation, { isolationLevel: "Serializable" });
  tx.companySettings.updateMany = async () => ({ count: 0 });
  audit = undefined;
  await assert.rejects(saveCompanyProfile(db as never, owner, input()), { status: 409 });
  assert.equal(audit, undefined);
});
