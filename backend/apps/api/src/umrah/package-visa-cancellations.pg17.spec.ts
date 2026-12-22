import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { AuthUser } from "../auth/auth.types";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { AccountingService } from "../finance/accounting.service";
import { ReceiptOperations } from "../finance/receipt-operations";
import { ForeignSettlements } from "../finance/foreign-settlements";
import { ForeignPartialReceipts } from "../finance/foreign-partial-receipts";
import { PartialInvoiceCancellations } from "../workflows/partial-invoice-cancellations";
import { ForeignInvoiceRefunds } from "../workflows/foreign-invoice-refunds";
import { postPackageVoucher } from "./package-vouchers";

test("PG17 pending package visa closure is atomic, reviewed, immutable and processing-safe", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async t => {
  const raw = process.env.ZAT_SYNTHETIC_DATABASE_URL!, url = new URL(raw);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/zat_synthetic_financial_corrections_20261221");
  assert.equal(process.env.DATABASE_URL, raw);
  const db = new PrismaClient({ datasourceUrl: raw });
  try {
    const [version] = await db.$queryRaw<{ n: number }[]>`SELECT current_setting('server_version_num')::integer n`;
    assert.ok(version.n >= 170000 && version.n < 180000);
    for (const [code, type] of [["1100","ASSET"],["1200","ASSET"],["1300","ASSET"],["2100","LIABILITY"],["4100","REVENUE"],["5100","EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, type, name: "Synthetic package visa account" } });
    const tag = randomUUID();
    const branch = await db.branch.create({ data: { code: tag, name: "Synthetic visa closure branch" } });
    const staff = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic visa closure operator", passwordHash: "invalid" } });
    const supplier = await db.supplier.create({ data: { name: "Synthetic unsubmitted visa supplier" } });
    const actor = { id: staff.id, isSuperAdmin: true, defaultBranchId: branch.id } as AuthUser;
    const seq = new SequenceService(db as never), audit = new AuditService(db as never), accounting = new AccountingService(db as never, seq, audit);
    const cancellations = new PartialInvoiceCancellations(db as never, accounting, audit), refunds = new ForeignInvoiceRefunds(db as never, seq, audit, accounting);
    const receipts = new ReceiptOperations(db as never, seq, audit, accounting), settlements = new ForeignSettlements(db as never, seq, audit, accounting), partials = new ForeignPartialReceipts(db as never, seq, audit, accounting);
    const quote = { buying: { currency: "SAR", amount: "10", roe: "75" }, selling: { currency: "USD", amount: "100", roe: "125" } };
    const fixture = async (foreign = false) => {
      const customer = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Synthetic package visa customer", branchId: branch.id } });
      const passengers = await Promise.all([1,2].map(n => db.passenger.create({ data: { fullName: `Synthetic visa passenger ${n}`, passportNumber: `SYN-${n}-${randomUUID()}`, customerId: customer.id } })));
      const booking = await postPackageVoucher(db as never, seq, audit, accounting, actor, { date: "2003-01-01", customerId: customer.id, components: passengers.map(p => ({ kind: "VISA", description: "Synthetic unsubmitted visa", qty: 1, passengerId: p.id, supplierId: supplier.id, buying: foreign ? "750" : "10", selling: foreign ? "12500" : "20", ...(foreign ? { foreignPricing: quote } : {}) })) }, randomUUID());
      const visas = await db.umrahVisa.findMany({ where: { bookingId: booking.id }, orderBy: { id: "asc" } });
      assert.equal(visas.length, 2);
      await db.umrahVisa.update({ where: { id: visas[1].id }, data: { status: "READY" } });
      return { booking, visas, customer };
    };
    const state = async (id: string) => ({ parent: await db.umrahBooking.findUniqueOrThrow({ where: { id } }), visas: await db.umrahVisa.findMany({ where: { bookingId: id }, orderBy: { id: "asc" } }), journals: await db.journalEntry.count({ where: { sourceId: id } }), proofs: await db.$queryRaw`SELECT * FROM "PackageVisaCancellation" WHERE "bookingId"=${id}` });
    const cancellation = async (id: string) => {
      const review = await cancellations.preview(actor, "package", id);
      return { date: new Date().toISOString().slice(0,10), reason: "Synthetic unsubmitted package cancellation", method: "BANK", reviewed: true, supplierCreditReviewed: true, reviewToken: review.reviewToken, lines: review.payouts.map(p => ({ id: p.id, roe: p.currency === "PKR" ? "1" : "125" })) };
    };
    await t.test("unpaid package cancels both pending statuses once; proof and closed identities are immutable", async () => {
      const f = await fixture(), body = await cancellation(f.booking.id), before = await state(f.booking.id);
      await assert.rejects(cancellations.post({ ...actor, isSuperAdmin: false }, "package", f.booking.id, body, randomUUID()), { status: 403 });
      await assert.rejects(db.umrahBooking.update({ where: { id: f.booking.id }, data: { status: "CANCELLED" } }));
      await assert.rejects(db.umrahVisa.update({ where: { id: f.visas[0].id }, data: { cost: "999" } }), /commercial identity/);
      assert.deepEqual(await state(f.booking.id), before);
      const failedAudit = new PartialInvoiceCancellations(db as never, accounting, { log: async () => { throw Error("Synthetic visa audit failure"); } } as never);
      await assert.rejects(failedAudit.post(actor, "package", f.booking.id, body, randomUUID()), /Synthetic visa audit failure/);
      assert.deepEqual(await state(f.booking.id), before);
      const key = randomUUID(), results = await Promise.all([1,2,3,4].map(() => cancellations.post(actor, "package", f.booking.id, body, key)));
      assert.equal(new Set(results.map(r => r.id)).size, 1);
      assert.equal(results[0].amountPKR, "0.00"); assert.equal(results[0].evidence.waivedPKR, "40.00");
      const closed = await state(f.booking.id); assert.equal(closed.parent.status, "CANCELLED"); assert.ok(closed.visas.every(v => v.status === "CANCELLED"));
      const [proof] = await db.$queryRaw<{ reviewedCancellationId: string; priorVisas: { id: string; status: string }[] }[]>`SELECT * FROM "PackageVisaCancellation" WHERE "bookingId"=${f.booking.id}`;
      assert.equal(proof.reviewedCancellationId, results[0].id);
      assert.deepEqual(proof.priorVisas.map(v => v.status).sort(), ["DOCUMENT_PENDING","READY"]);
      assert.equal((await cancellations.submission(actor, key)).id, results[0].id);
      await assert.rejects(cancellations.post(actor, "package", f.booking.id, { ...body, reason: "Changed" }, key), { status: 409 });
      for (const change of [{ status: "PROCESSING" as const }, { applicationNumber: "SYN-LATE" }, { passportNumber: "CHANGED" }, { cost: "999" }]) await assert.rejects(db.umrahVisa.update({ where: { id: f.visas[0].id }, data: change }), /immutable/);
      await assert.rejects(db.umrahVisa.delete({ where: { id: f.visas[0].id } }), /immutable/);
      await assert.rejects(db.umrahVisa.create({ data: { bookingId: f.booking.id, passengerId: f.visas[0].passengerId } }), /immutable/);
      await assert.rejects(db.umrahBooking.update({ where: { id: f.booking.id }, data: { status: "DRAFT" } }));
      await assert.rejects(db.$executeRaw`UPDATE "PackageVisaCancellation" SET "priorVisas"='[]'::jsonb WHERE "bookingId"=${f.booking.id}`);
      await assert.rejects(db.$executeRaw`DELETE FROM "PackageVisaCancellation" WHERE "bookingId"=${f.booking.id}`);
      await db.umrahVisa.update({ where: { id: f.visas[0].id }, data: { notes: "Synthetic post-cancellation note" } });
      assert.equal((await db.umrahVisa.findUniqueOrThrow({ where: { id: f.visas[0].id } })).status, "CANCELLED");
    });
    await t.test("preview includes operational status; stale ready-state review cannot post", async () => {
      const f = await fixture(), body = await cancellation(f.booking.id);
      await db.umrahVisa.update({ where: { id: f.visas[0].id }, data: { status: "READY" } });
      const before = await state(f.booking.id);
      await assert.rejects(cancellations.post(actor, "package", f.booking.id, body, randomUUID()), { status: 409 });
      assert.deepEqual(await state(f.booking.id), before);
    });
    await t.test("submitted or processed metadata always blocks both financial paths without mutations", async () => {
      const forbidden = [{ status: "SUBMITTED" as const }, { status: "PROCESSING" as const }, { status: "APPROVED" as const }, { status: "REJECTED" as const }, { status: "EXPIRED" as const }, { applicationNumber: "SYN-APPLICATION" }, { submittedAt: new Date("2003-01-02") }, { visaNumber: "SYN-VISA" }, { approvedAt: new Date("2003-01-02") }, { expiresAt: new Date("2003-12-31") }];
      for (const data of forbidden) {
        const f = await fixture(true);
        await db.umrahVisa.update({ where: { id: f.visas[0].id }, data });
        const before = await state(f.booking.id);
        await assert.rejects(cancellations.preview(actor, "package", f.booking.id), { status: 409 });
        await assert.rejects(refunds.preview(actor, "package", f.booking.id), { status: 409 });
        await assert.rejects(db.umrahVisa.update({ where: { id: f.visas[0].id }, data: { status: "READY", applicationNumber: null, submittedAt: null, visaNumber: null, approvedAt: null, expiresAt: null } }), /processing history/);
        assert.deepEqual(await state(f.booking.id), before);
      }
    });
    await t.test("late database rejection rolls back parent, visa closure, proof and financial journals", async () => {
      const f = await fixture(), body = await cancellation(f.booking.id), before = await state(f.booking.id);
      await db.$executeRawUnsafe(`CREATE FUNCTION synthetic_package_visa_closure_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic late package visa failure'; END $$`);
      await db.$executeRawUnsafe(`CREATE TRIGGER synthetic_package_visa_closure_failure AFTER INSERT ON "PackageVisaCancellation" FOR EACH ROW EXECUTE FUNCTION synthetic_package_visa_closure_failure()`);
      try { await assert.rejects(cancellations.post(actor, "package", f.booking.id, body, randomUUID()), /Synthetic late package visa failure/); }
      finally { await db.$executeRawUnsafe(`DROP TRIGGER synthetic_package_visa_closure_failure ON "PackageVisaCancellation"`); await db.$executeRawUnsafe(`DROP FUNCTION synthetic_package_visa_closure_failure()`); }
      assert.deepEqual(await state(f.booking.id), before);
    });
    await t.test("PKR partial collection returns actual cash and closes unsubmitted visas", async () => {
      const f = await fixture();
      const receipt = await receipts.create({ customerId: f.customer.id, branchId: branch.id, bookingId: f.booking.id, amount: "15", method: "CASH" }, actor, randomUUID());
      await receipts.review(receipt.id, true, actor);
      const result = await cancellations.post(actor, "package", f.booking.id, await cancellation(f.booking.id), randomUUID());
      assert.equal(result.amountPKR, "15.00"); assert.equal(result.evidence.waivedPKR, "25.00");
      assert.ok((await state(f.booking.id)).visas.every(v => v.status === "CANCELLED"));
    });
    await t.test("foreign partial receipts and full foreign refund use the same atomic operational closure", async () => {
      for (const full of [false,true]) {
        const f = await fixture(true), query = { customerId: f.customer.id, branchId: branch.id, currency: "USD" };
        if (full) {
          const rows = (await settlements.candidates(query, actor)).rows; assert.equal(rows.length, 2);
          await settlements.post(actor, { ...query, date: "2003-01-02", roe: "125", method: "BANK", reviewed: true, lines: rows.map(r => ({ lineId: r.lineId, reviewToken: r.reviewToken })) }, randomUUID());
          const review = await refunds.preview(actor, "package", f.booking.id);
          const body = { date: "2003-01-03", reason: "Synthetic foreign package withdrawal before submission", method: "BANK", reviewed: true, supplierCreditReviewed: true, lines: review.rows.map(r => ({ allocationId: r.allocationId, reviewToken: r.reviewToken, customerFeeNative: "0.00", supplierFeeNative: "0.00", refundROE: "125" })) };
          const key = randomUUID(), results = await Promise.all([1,2,3,4].map(() => refunds.post(actor, "package", f.booking.id, body, key)));
          assert.equal(new Set(results.map(r => r.id)).size, 1); assert.equal(results[0].paidPKR, "25000.00");
          const [proof] = await db.$queryRaw<{ foreignRefundId: string }[]>`SELECT * FROM "PackageVisaCancellation" WHERE "bookingId"=${f.booking.id}`;
          assert.equal(proof.foreignRefundId, results[0].id);
          assert.equal((await refunds.recover(actor, "package", f.booking.id, key)).id, results[0].id);
        } else {
          const rows = (await partials.candidates(query, actor)).rows; assert.equal(rows.length, 2);
          for (const row of rows) await partials.post(actor, { customerId: f.customer.id, branchId: branch.id, lineId: row.lineId, reviewToken: row.reviewToken, date: "2003-01-02", nativeAmount: "30", roe: "125", method: "BANK", reviewed: true }, randomUUID());
          const result = await cancellations.post(actor, "package", f.booking.id, await cancellation(f.booking.id), randomUUID());
          assert.equal(result.amountPKR, "7500.00"); assert.equal(result.evidence.waivedPKR, "17500.00");
        }
        assert.ok((await state(f.booking.id)).visas.every(v => v.status === "CANCELLED"));
        const lines = await db.journalLine.findMany({ where: { journal: { sourceId: f.booking.id, status: "POSTED" } } });
        assert.equal(lines.reduce((n,l) => n.plus(l.debit).minus(l.credit), new (await import("@prisma/client")).Prisma.Decimal(0)).toFixed(2), "0.00");
      }
    });
    await t.test("concurrent provider processing and cancellation cannot leave an active visa on a closed package", async () => {
      const f = await fixture(), body = await cancellation(f.booking.id);
      const results = await Promise.allSettled([cancellations.post(actor, "package", f.booking.id, body, randomUUID()), db.umrahVisa.update({ where: { id: f.visas[0].id }, data: { status: "PROCESSING" } })]);
      assert.ok(results.some(r => r.status === "fulfilled"));
      const final = await state(f.booking.id);
      if (final.parent.status === "CANCELLED") { assert.ok(final.visas.every(v => v.status === "CANCELLED")); assert.equal((final.proofs as unknown[]).length, 1); }
      else { assert.equal(final.visas.find(v => v.id === f.visas[0].id)!.status, "PROCESSING"); assert.equal(final.journals, 2); assert.equal((final.proofs as unknown[]).length, 0); }
    });
  } finally { await db.$disconnect(); }
});
