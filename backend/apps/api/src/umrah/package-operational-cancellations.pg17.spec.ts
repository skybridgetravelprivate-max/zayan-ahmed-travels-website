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
import { linkPackageComponent, readPackageComponentLinks } from "./package-component-links";

test("PG17 package-only unstarted ticket hotel transport and visa cancellation is coordinated", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async t => {
  const raw = process.env.ZAT_SYNTHETIC_DATABASE_URL!, url = new URL(raw);
  assert.equal(url.hostname, "127.0.0.1"); assert.equal(url.pathname, "/zat_synthetic_financial_corrections_20261221"); assert.equal(process.env.DATABASE_URL, raw);
  const db = new PrismaClient({ datasourceUrl: raw });
  try {
    const [version] = await db.$queryRaw<{ n: number }[]>`SELECT current_setting('server_version_num')::integer n`;
    assert.ok(version.n >= 170000 && version.n < 180000);
    for (const [code,type] of [["1100","ASSET"],["1200","ASSET"],["1300","ASSET"],["2100","LIABILITY"],["4100","REVENUE"],["5100","EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, type, name: "Synthetic operational package account" } });
    const tag = randomUUID(), branch = await db.branch.create({ data: { code: tag, name: "Synthetic package operational branch" } });
    const staff = await db.user.create({ data: { username: tag, email: tag+"@example.invalid", fullName: "Synthetic package operator", passwordHash: "invalid" } });
    const supplier = await db.supplier.create({ data: { name: "Synthetic package operational supplier" } });
    const hotel = await db.hotel.create({ data: { hotelNumber: tag, name: "Synthetic tentative hotel", city: "Synthetic", country: "Synthetic" } });
    const actor = { id: staff.id, isSuperAdmin: true, defaultBranchId: branch.id } as AuthUser;
    const seq = new SequenceService(db as never), audit = new AuditService(db as never), accounting = new AccountingService(db as never, seq, audit);
    const cancellations = new PartialInvoiceCancellations(db as never, accounting, audit), refunds = new ForeignInvoiceRefunds(db as never, seq, audit, accounting);
    const receipts = new ReceiptOperations(db as never, seq, audit, accounting), settlements = new ForeignSettlements(db as never, seq, audit, accounting), partials = new ForeignPartialReceipts(db as never, seq, audit, accounting);
    const quote = { buying: { currency: "SAR", amount: "10", roe: "75" }, selling: { currency: "USD", amount: "100", roe: "125" } };
    const fixture = async (foreign = false) => {
      const customer = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Synthetic operational package customer", branchId: branch.id } });
      const passenger = await db.passenger.create({ data: { fullName: "Synthetic package passenger", customerId: customer.id } });
      const scope = { customerId: customer.id, branchId: branch.id, supplierId: supplier.id };
      const booking = await postPackageVoucher(db as never, seq, audit, accounting, actor, { date: "2003-01-01", customerId: customer.id, components: ["TICKET","HOTEL","TRANSPORT","VISA"].map(kind => ({ kind, description: "Synthetic "+kind, qty: 1, buying: foreign ? "750" : "10", selling: foreign ? "12500" : "20", supplierId: supplier.id, ...(foreign ? { foreignPricing: quote } : {}), ...(kind === "VISA" ? { passengerId: passenger.id } : {}) })) }, randomUUID());
      const ticket = await db.ticketSale.create({ data: { ...scope, passengerId: passenger.id } });
      const stay = await db.hotelBooking.create({ data: { ...scope, bookingNumber: randomUUID(), hotelId: hotel.id, checkIn: new Date("2003-02-01"), checkOut: new Date("2003-02-02"), nights: 1 } });
      const transport = await db.transportBooking.create({ data: { ...scope, bookingNumber: randomUUID(), tripDate: new Date("2003-02-01"), tripTime: "10:00", pickup: "Synthetic A", dropoff: "Synthetic B", umrahBookingId: booking.id } });
      for (const [componentIndex,record] of [ticket,stay,transport].entries()) await linkPackageComponent(db as never, audit, actor, booking.id, { componentIndex, bookingId: record.id, reviewed: true });
      return { booking, ticket, stay, transport, customer };
    };
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const state = async (f: Fixture) => ({ parent: await db.umrahBooking.findUniqueOrThrow({ where: { id: f.booking.id } }), ticket: await db.ticketSale.findUniqueOrThrow({ where: { id: f.ticket.id } }), stay: await db.hotelBooking.findUniqueOrThrow({ where: { id: f.stay.id } }), transport: await db.transportBooking.findUniqueOrThrow({ where: { id: f.transport.id } }), visas: await db.umrahVisa.findMany({ where: { bookingId: f.booking.id }, orderBy: { id: "asc" } }), journals: await db.journalEntry.count({ where: { sourceId: { in: [f.booking.id,f.ticket.id,f.stay.id,f.transport.id] } } }), operationalProofs: await db.$queryRaw`SELECT * FROM "PackageOperationalCancellation" WHERE "bookingId"=${f.booking.id}`, visaProofs: await db.$queryRaw`SELECT * FROM "PackageVisaCancellation" WHERE "bookingId"=${f.booking.id}` });
    const body = async (id: string) => {
      const review = await cancellations.preview(actor, "package", id);
      return { reviewToken: review.reviewToken, date: new Date().toISOString().slice(0,10), reason: "Synthetic coordinated package cancellation", method: "BANK", reviewed: true, supplierCreditReviewed: true, lines: review.payouts.map(p => ({ id: p.id, roe: p.currency === "PKR" ? "1" : "125" })) };
    };
    const assertClosed = async (f: Fixture) => {
      const closed = await state(f);
      assert.equal(closed.parent.status, "CANCELLED"); assert.equal(closed.ticket.status, "CANCELLED"); assert.equal(closed.stay.status, "CANCELLED"); assert.equal(closed.transport.status, "CANCELLED"); assert.ok(closed.visas.every(v => v.status === "CANCELLED"));
      assert.equal((closed.operationalProofs as unknown[]).length, 1); assert.equal((closed.visaProofs as unknown[]).length, 1);
      assert.equal(await db.journalEntry.count({ where: { sourceId: { in: [f.ticket.id,f.stay.id,f.transport.id] } } }), 0);
      assert.equal((await readPackageComponentLinks(db as never, actor, f.booking.id)).links.length, 3);
    };
    await t.test("unpaid four-way retry closes local operations and visa with one financial proof", async () => {
      const f = await fixture(), request = await body(f.booking.id), before = await state(f);
      await assert.rejects(cancellations.post({ ...actor, isSuperAdmin: false }, "package", f.booking.id, request, randomUUID()), { status: 403 });
      await assert.rejects(db.umrahBooking.update({ where: { id: f.booking.id }, data: { status: "CANCELLED" } }));
      assert.deepEqual(await state(f), before);
      const key = randomUUID(), saved = await Promise.all([1,2,3,4].map(() => cancellations.post(actor, "package", f.booking.id, request, key)));
      assert.equal(new Set(saved.map(r => r.id)).size, 1); assert.equal(saved[0].amountPKR, "0.00"); assert.equal(saved[0].evidence.waivedPKR, "80.00");
      await assertClosed(f);
      const [proof] = await db.$queryRaw<{ reviewedCancellationId: string; priorOperations: { kind: string }[] }[]>`SELECT * FROM "PackageOperationalCancellation" WHERE "bookingId"=${f.booking.id}`;
      assert.equal(proof.reviewedCancellationId, saved[0].id); assert.deepEqual(proof.priorOperations.map(p => p.kind), ["TICKET","HOTEL","TRANSPORT"]);
      assert.equal((await cancellations.submission(actor, key)).id, saved[0].id);
      await assert.rejects(cancellations.post(actor, "package", f.booking.id, { ...request, reason: "Changed" }, key), { status: 409 });
      await assert.rejects(db.ticketSale.update({ where: { id: f.ticket.id }, data: { status: "BOOKED" } }));
      await assert.rejects(db.hotelBooking.update({ where: { id: f.stay.id }, data: { status: "TENTATIVE", cancelledAt: null } }));
      await assert.rejects(db.transportBooking.update({ where: { id: f.transport.id }, data: { driverName: "Late assignment" } }));
      await assert.rejects(db.hotelStaySegment.create({ data: { bookingId: f.stay.id, hotelId: hotel.id, supplierId: supplier.id, checkIn: f.stay.checkIn, checkOut: f.stay.checkOut, nights: 1 } }));
      await assert.rejects(db.$executeRaw`DELETE FROM "PackageOperationalCancellation" WHERE "bookingId"=${f.booking.id}`);
      await assert.rejects(db.$executeRaw`UPDATE "PackageOperationalCancellation" SET "priorOperations"='[]'::jsonb WHERE "bookingId"=${f.booking.id}`);
      await db.hotelBooking.update({ where: { id: f.stay.id }, data: { notes: "Synthetic closed record note" } });
      assert.equal((await db.hotelBooking.findUniqueOrThrow({ where: { id: f.stay.id } })).status, "CANCELLED");
    });
    await t.test("service changes invalidate the preview; package child cannot acquire independent journals", async () => {
      const f = await fixture(), request = await body(f.booking.id);
      await db.ticketSale.update({ where: { id: f.ticket.id }, data: { sector: "Synthetic revised itinerary" } });
      const before = await state(f);
      await assert.rejects(cancellations.post(actor, "package", f.booking.id, request, randomUUID()), { status: 409 });
      await assert.rejects(db.journalEntry.create({ data: { entryNumber: randomUUID(), date: new Date(), module: "ticket", sourceId: f.ticket.id, branchId: branch.id } }));
      assert.deepEqual(await state(f), before);
    });
    await t.test("provider ticket confirmation or assignment blocks both paths and cannot be erased", async () => {
      for (const mode of ["ticket-number","issued","hotel-confirmed","hotel-definite","driver","completed"] as const) {
        const f = await fixture(true);
        if (mode === "ticket-number") await db.ticketSale.update({ where: { id: f.ticket.id }, data: { ticketNumber: "SYN-"+randomUUID() } });
        else if (mode === "issued") await db.ticketSale.update({ where: { id: f.ticket.id }, data: { status: "ISSUED" } });
        else if (mode === "hotel-confirmed") await db.hotelBooking.update({ where: { id: f.stay.id }, data: { status: "CONFIRMED" } });
        else if (mode === "hotel-definite") await db.hotelBooking.update({ where: { id: f.stay.id }, data: { type: "DEFINITE" } });
        else if (mode === "driver") await db.transportBooking.update({ where: { id: f.transport.id }, data: { driverName: "Synthetic assigned driver" } });
        else await db.transportBooking.update({ where: { id: f.transport.id }, data: { status: "COMPLETED" } });
        const before = await state(f);
        await assert.rejects(cancellations.preview(actor, "package", f.booking.id), { status: 409 });
        await assert.rejects(refunds.preview(actor, "package", f.booking.id), { status: 409 });
        if (mode === "ticket-number") await assert.rejects(db.ticketSale.update({ where: { id: f.ticket.id }, data: { ticketNumber: null } }));
        else if (mode === "issued") await assert.rejects(db.ticketSale.update({ where: { id: f.ticket.id }, data: { status: "BOOKED" } }));
        else if (mode === "hotel-confirmed") await assert.rejects(db.hotelBooking.update({ where: { id: f.stay.id }, data: { status: "TENTATIVE" } }));
        else if (mode === "hotel-definite") await assert.rejects(db.hotelBooking.update({ where: { id: f.stay.id }, data: { type: "TENTATIVE" } }));
        else if (mode === "driver") await assert.rejects(db.transportBooking.update({ where: { id: f.transport.id }, data: { driverName: null } }));
        else await assert.rejects(db.transportBooking.update({ where: { id: f.transport.id }, data: { status: "Reserved" } }));
        assert.deepEqual(await state(f), before);
      }
    });
    await t.test("stay inventory history cannot be deleted to evade eligibility", async () => {
      const f = await fixture();
      const segment = await db.hotelStaySegment.create({ data: { bookingId: f.stay.id, hotelId: hotel.id, supplierId: supplier.id, checkIn: f.stay.checkIn, checkOut: f.stay.checkOut, nights: 1, confirmationNo: "SYN-CONFIRM" } });
      await assert.rejects(cancellations.preview(actor, "package", f.booking.id), { status: 409 });
      await assert.rejects(db.hotelStaySegment.delete({ where: { id: segment.id } }));
      assert.equal(await db.hotelStaySegment.count({ where: { bookingId: f.stay.id } }), 1);
    });
    await t.test("late failure rolls back financial journals plus every operational and visa closure", async () => {
      const f = await fixture(), request = await body(f.booking.id), before = await state(f);
      await assert.rejects(new PartialInvoiceCancellations(db as never, accounting, { log: async () => { throw Error("Synthetic operational audit failure"); } } as never).post(actor, "package", f.booking.id, request, randomUUID()), /Synthetic operational audit failure/);
      assert.deepEqual(await state(f), before);
      await db.$executeRawUnsafe(`CREATE FUNCTION synthetic_package_operation_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic late package operation failure'; END $$`);
      await db.$executeRawUnsafe(`CREATE TRIGGER synthetic_package_operation_failure AFTER INSERT ON "PackageOperationalCancellation" FOR EACH ROW EXECUTE FUNCTION synthetic_package_operation_failure()`);
      try { await assert.rejects(cancellations.post(actor, "package", f.booking.id, request, randomUUID()), /Synthetic late package operation failure/); }
      finally { await db.$executeRawUnsafe(`DROP TRIGGER synthetic_package_operation_failure ON "PackageOperationalCancellation"`); await db.$executeRawUnsafe(`DROP FUNCTION synthetic_package_operation_failure()`); }
      assert.deepEqual(await state(f), before);
    });
    await t.test("PKR and foreign partial receipts and full foreign refund close only the owning package", async () => {
      for (const mode of ["pkr-partial","foreign-partial","foreign-full"] as const) {
        const f = await fixture(mode !== "pkr-partial"), untouched = await fixture();
        const untouchedBefore = await state(untouched);
        if (mode === "pkr-partial") {
          const receipt = await receipts.create({ customerId: f.customer.id, branchId: branch.id, bookingId: f.booking.id, amount: "15", method: "CASH" }, actor, randomUUID()); await receipts.review(receipt.id, true, actor);
          const result = await cancellations.post(actor, "package", f.booking.id, await body(f.booking.id), randomUUID()); assert.equal(result.amountPKR, "15.00"); assert.equal(result.evidence.waivedPKR, "65.00");
        } else {
          const query = { customerId: f.customer.id, branchId: branch.id, currency: "USD" };
          if (mode === "foreign-partial") {
            const rows = (await partials.candidates(query, actor)).rows; assert.equal(rows.length, 4);
            for (const row of rows) await partials.post(actor, { customerId: f.customer.id, branchId: branch.id, lineId: row.lineId, reviewToken: row.reviewToken, date: "2003-01-02", nativeAmount: "30", roe: "125", method: "BANK", reviewed: true }, randomUUID());
            const result = await cancellations.post(actor, "package", f.booking.id, await body(f.booking.id), randomUUID()); assert.equal(result.amountPKR, "15000.00"); assert.equal(result.evidence.waivedPKR, "35000.00");
          } else {
            const rows = (await settlements.candidates(query, actor)).rows; assert.equal(rows.length, 4);
            await settlements.post(actor, { ...query, date: "2003-01-02", roe: "125", method: "BANK", reviewed: true, lines: rows.map(r => ({ lineId: r.lineId, reviewToken: r.reviewToken })) }, randomUUID());
            const review = await refunds.preview(actor, "package", f.booking.id), request = { date: "2003-01-03", reason: "Synthetic unstarted package refund", method: "BANK", reviewed: true, supplierCreditReviewed: true, lines: review.rows.map(r => ({ allocationId: r.allocationId, reviewToken: r.reviewToken, customerFeeNative: "0.00", supplierFeeNative: "0.00", refundROE: "125" })) };
            const key = randomUUID(), results = await Promise.all([1,2,3,4].map(() => refunds.post(actor, "package", f.booking.id, request, key))); assert.equal(new Set(results.map(r => r.id)).size, 1); assert.equal(results[0].paidPKR, "50000.00");
            const [proof] = await db.$queryRaw<{ foreignRefundId: string }[]>`SELECT * FROM "PackageOperationalCancellation" WHERE "bookingId"=${f.booking.id}`; assert.equal(proof.foreignRefundId, results[0].id);
          }
        }
        await assertClosed(f); assert.deepEqual(await state(untouched), untouchedBefore);
      }
    });
    await t.test("driver assignment racing cancellation produces one coherent outcome", async () => {
      const f = await fixture(), request = await body(f.booking.id);
      const results = await Promise.allSettled([cancellations.post(actor, "package", f.booking.id, request, randomUUID()), db.transportBooking.update({ where: { id: f.transport.id }, data: { driverName: "Synthetic concurrent driver" } })]);
      assert.ok(results.some(r => r.status === "fulfilled"));
      const final = await state(f);
      if (final.parent.status === "CANCELLED") await assertClosed(f);
      else { assert.equal(final.transport.driverName, "Synthetic concurrent driver"); assert.equal(final.journals, 2); assert.equal((final.operationalProofs as unknown[]).length, 0); assert.equal((final.visaProofs as unknown[]).length, 0); assert.equal(final.visas[0].status, "DOCUMENT_PENDING"); }
    });
  } finally { await db.$disconnect(); }
});
