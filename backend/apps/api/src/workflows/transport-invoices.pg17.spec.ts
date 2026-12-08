import { readInvoiceContext } from "../finance/invoice-context";
import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { postTransportInvoice, transportInvoiceDetails, transportInvoiceSubmission } from "./transport-invoices";
import { AccountingService } from "../finance/accounting.service";
import { ReceiptOperations } from "../finance/receipt-operations";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import type { AuthUser } from "../auth/auth.types";
import { cancelTransportInvoice, recoverTransportCancellation } from "./transport-cancellation";
import { PdfController } from "../documents/documents.controller";
import { DocumentPdfService } from "../documents/document-pdf.service";

test("PG17 grouped transport posts once with separate suppliers, exact ledger and scoped receipt recovery", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    for (const [code, type] of [["1100", "ASSET"], ["1300", "ASSET"], ["2100", "LIABILITY"], ["4400", "REVENUE"], ["5100", "EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, name: "Synthetic transport account", type } });
    const branch = await db.branch.create({ data: { code: randomUUID(), name: "Synthetic transport branch" } });
    const foreign = await db.branch.create({ data: { code: randomUUID(), name: "Synthetic foreign transport branch" } });
    const userRow = await db.user.create({ data: { username: randomUUID(), email: randomUUID() + "@example.invalid", passwordHash: "invalid", fullName: "Synthetic transport staff" } });
    const user = { id: userRow.id, isSuperAdmin: false, defaultBranchId: branch.id, branchIds: [branch.id], permissions: ["transport.create", "transport.view"] } as AuthUser;
    const customer = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Synthetic trip customer", branchId: branch.id } });
    const foreignCustomer = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Synthetic foreign trip customer", branchId: foreign.id } });
    const suppliers = await Promise.all([1, 2].map(i => db.supplier.create({ data: { name: "Synthetic trip supplier " + i } })));
    const vehicle = await db.vehicle.create({ data: { plateNumber: randomUUID(), type: "Synthetic van", capacity: 2 } });
    const audit = new AuditService(db as never), seq = new SequenceService(db as never), accounting = new AccountingService(db as never, seq, audit);
    const flights = [{ flightNumber: "SYN42", from: "ISB", to: "JED", departureAt: "2035-01-02T05:00:00Z", arrivalAt: "2035-01-02T09:00:00Z" }];
    const trip = { flights, customerId: customer.id, supplierId: suppliers[0].id, vehicleId: vehicle.id, pickup: "Synthetic airport", dropoff: "Synthetic hotel", tripDate: "2035-01-02", tripTime: "23:59", paxCount: 2, cost: "0.12", sellingPrice: "0.31" };
    const body = { context: { manualVoucherNo: "SYN-TRANSPORT" }, date: "2035-01-01", trips: [trip, { ...trip, supplierId: suppliers[1].id, cost: "0.22", sellingPrice: "0.41" }] }, key = randomUUID();
    const post = (body: unknown, key: string, operator = user, logger = audit) => postTransportInvoice(db as never, seq, accounting, logger, operator, body, key);
    const invoices = await Promise.all(Array.from({ length: 4 }, () => post(body, key)));
    const invoice = invoices[0];
    assert.equal((await db.invoiceContext.findUniqueOrThrow({ where: { kind_sourceId: { kind: "TRANSPORT", sourceId: invoice.id } } })).manualVoucherNo, "SYN-TRANSPORT");
    assert.deepEqual(await readInvoiceContext(db as never, user, "TRANSPORT", invoice.id), { manualVoucherNo: "SYN-TRANSPORT", consultantName: null, shirkaName: null });
    assert.equal(new Set(invoices.map(row => row.id)).size, 1); assert.equal(invoice.bookings.length, 2);
    assert.equal(await db.transportInvoice.count({ where: { createdById: user.id } }), 1);
    assert.equal(await db.transportVoucher.count({ where: { bookingId: { in: invoice.bookings.map(row => row.id) } } }), 2);
    assert.ok(invoice.bookings.every(row => row.invoiceId === invoice.id && row.paid.isZero() && row.tripDate.toISOString() === "2035-01-02T23:59:00.000Z"));
    assert.equal("fingerprint" in invoice, false);
    for (const row of invoice.bookings) assert.deepEqual(row.flightItinerary, { version: 1, flights: flights.map(leg => ({ ...leg, departureAt: new Date(leg.departureAt).toISOString(), arrivalAt: new Date(leg.arrivalAt).toISOString() })) });
    await assert.rejects(post({ ...body, trips: [{ ...trip, flights: [{ ...flights[0], flightNumber: "CHANGED" }] }, body.trips[1]] }, key), { status: 409 });
    const legacy = await db.transportBooking.create({ data: { bookingNumber: randomUUID(), tripDate: new Date("2035-01-02") } });
    assert.equal(legacy.flightItinerary, null);
    await assert.rejects(db.transportBooking.update({ where: { id: legacy.id }, data: { flightItinerary: {} } }));
    const journals = await db.journalEntry.findMany({ where: { sourceId: { in: invoice.bookings.map(row => row.id) } }, include: { lines: { include: { account: true } } } });
    assert.equal(journals.length, 4);
    for (const journal of journals) { assert.equal(journal.date.toISOString(), "2035-01-01T00:00:00.000Z"); assert.equal(journal.lines.reduce((sum, line) => sum.plus(line.debit).minus(line.credit), new Prisma.Decimal(0)).toFixed(2), "0.00"); }
    assert.equal(journals.flatMap(row => row.lines).filter(line => line.account.code === "4400").reduce((sum, line) => sum.plus(line.credit), new Prisma.Decimal(0)).toFixed(2), "0.72");
    const ap = await accounting.arAp("supplier");
    assert.equal(ap.find(row => row.partyId === suppliers[0].id)?.balance, "0.12"); assert.equal(ap.find(row => row.partyId === suppliers[1].id)?.balance, "0.22");
    assert.equal((await transportInvoiceSubmission(db as never, user, key)).id, invoice.id);
    await assert.rejects(transportInvoiceDetails(db as never, { ...user, branchIds: [foreign.id], defaultBranchId: foreign.id }, invoice.id));
    await assert.rejects(post({ ...body, notes: "Changed" }, key), { status: 409 });
    await assert.rejects(post({ ...body, trips: [trip, { ...trip, customerId: foreignCustomer.id }] }, randomUUID()));
    await assert.rejects(post({ ...body, trips: [trip, { ...trip, paxCount: 3 }] }, randomUUID()), { status: 400 });
    const failing = { log: async () => { throw new Error("Synthetic transport audit failure"); } } as unknown as AuditService;
    await assert.rejects(post(body, randomUUID(), user, failing), /Synthetic transport audit failure/);
    assert.equal(await db.transportInvoice.count({ where: { createdById: user.id } }), 1);
    const receipts = new ReceiptOperations(db as never, seq, audit, accounting);
    const receipt = await receipts.create({ transportBookingId: invoice.bookings[0].id, amount: "0.31", method: "CASH" }, { ...user, isSuperAdmin: true }, randomUUID());
    await receipts.review(receipt.id, true, { ...user, isSuperAdmin: true });
    assert.equal((await db.transportBooking.findUniqueOrThrow({ where: { id: invoice.bookings[0].id } })).paid.toFixed(2), "0.31");
    assert.equal((await db.transportBooking.findUniqueOrThrow({ where: { id: invoice.bookings[1].id } })).paid.toFixed(2), "0.00");
    await db.supplier.update({ where: { id: suppliers[0].id }, data: { status: "INACTIVE" } });
    assert.equal((await post(body, key)).id, invoice.id);
    await assert.rejects(post(body, randomUUID()), { status: 404 });
    const access = await db.$queryRaw<{ relrowsecurity: boolean; exposed: boolean }[]>`SELECT c.relrowsecurity, EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a LEFT JOIN pg_roles r ON r.oid=a.grantee WHERE a.grantee=0 OR r.rolname IN ('anon','authenticated','service_role')) AS exposed FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('TransportInvoice','TransportBooking','TransportVoucher')`;
    assert.equal(access.length, 3); assert.ok(access.every(row => row.relrowsecurity && !row.exposed));
  } finally { await db.$disconnect(); }
});

test("PG17 grouped transport cancellation offsets every unpaid trip exactly once and rejects uncertain finance", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async t => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    for (const [code, type] of [["1100", "ASSET"], ["1300", "ASSET"], ["2100", "LIABILITY"], ["4400", "REVENUE"], ["5100", "EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, name: "Synthetic cancellation account", type } });
    const branch = await db.branch.create({ data: { code: randomUUID(), name: "Synthetic cancellation branch" } });
    const actor = await db.user.create({ data: { username: randomUUID(), email: randomUUID() + "@example.invalid", passwordHash: "invalid", fullName: "Synthetic cancellation operator" } });
    const customer = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Synthetic cancellation customer", branchId: branch.id } });
    const suppliers = await Promise.all([1, 2].map(i => db.supplier.create({ data: { name: "Synthetic cancellation supplier " + i } })));
    const user = { ...actor, isSuperAdmin: true, permissions: [], roleNames: [], branchIds: [branch.id], defaultBranchId: branch.id } as AuthUser;
    const audit = new AuditService(db as never), seq = new SequenceService(db as never), accounting = new AccountingService(db as never, seq, audit);
    const body = { date: "2035-01-01", trips: suppliers.map((supplier, i) => ({ customerId: customer.id, supplierId: supplier.id, pickup: "Synthetic pickup", dropoff: "Synthetic dropoff", tripDate: "2035-01-02", tripTime: "12:00", paxCount: 1, cost: i ? "0.22" : "0.12", sellingPrice: i ? "0.41" : "0.31" })) };
    const make = () => postTransportInvoice(db as never, seq, accounting, audit, user, body, randomUUID());
    const invoice = await make(), key = randomUUID(), input = { reason: "Synthetic complete cancellation", reviewed: true };
    const counts = async () => ({ journals: await db.journalEntry.count(), audits: await db.auditLog.count() });
    await t.test("four retries create one complete cancellation and zero customer/supplier balance", async () => {
      const results = await Promise.all(Array.from({ length: 4 }, () => cancelTransportInvoice(db as never, accounting, audit, user, invoice.id, input, key)));
      assert.equal(new Set(results.map(row => row.id)).size, 1);
      assert.ok(results[0].bookings.every(row => row.status === "CANCELLED" && row.paid.isZero()));
      assert.equal(results[0].cancellation?.reason, input.reason); assert.equal("fingerprint" in results[0], false);
      const rows = await db.journalEntry.findMany({ where: { module: "transport", sourceId: { in: invoice.bookings.map(row => row.id) } }, include: { lines: true } });
      assert.equal(rows.length, 8); assert.equal(rows.filter(row => row.kind === "CANCELLATION").length, 4);
      for (const journal of rows) assert.equal(journal.lines.reduce((sum, line) => sum.plus(line.debit).minus(line.credit), new Prisma.Decimal(0)).toFixed(2), "0.00");
      assert.equal((await accounting.arAp("customer")).find(row => row.partyId === customer.id)?.balance ?? "0.00", "0.00");
      for (const supplier of suppliers) assert.equal((await accounting.arAp("supplier")).find(row => row.partyId === supplier.id)?.balance ?? "0.00", "0.00");
      assert.equal((await recoverTransportCancellation(db as never, user, invoice.id, key)).id, invoice.id);
      for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
        const output: string[] = [], document = { fontSize: () => document, text: (value: string) => { output.push(value); return document; } };
        const pdf = new DocumentPdfService(db as never);
        const renderer = { parseMode: pdf.parseMode.bind(pdf), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string, string][]) => output.push(...pairs.flat()), pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => draw(document) };
        await new PdfController(db as never, renderer as never).transportInvoice(invoice.id, mode, {} as never, { user } as never);
        assert.ok(output.some(value => value.includes("CANCELLED")) && output.includes(input.reason));
        assert.equal(output.filter(value => value.startsWith("Balance: 0.00")).length, mode === "INCLUDED" ? 2 : 0);
        assert.equal(output.filter(value => value.startsWith("Original selling:")).length, mode === "INCLUDED" ? 2 : 0);
      }
      const before = await counts();
      await assert.rejects(cancelTransportInvoice(db as never, accounting, audit, user, invoice.id, { ...input, reason: "Changed" }, key), { status: 409 });
      await assert.rejects(cancelTransportInvoice(db as never, accounting, audit, user, invoice.id, input, randomUUID()), { status: 409 });
      assert.deepEqual(await counts(), before);
    });
    await t.test("late audit failure rolls every offset and trip state back", async () => {
      const second = await make(), before = await counts();
      const failing = { log: async () => { throw new Error("Synthetic cancellation audit failure"); } } as unknown as AuditService;
      await assert.rejects(cancelTransportInvoice(db as never, accounting, failing, user, second.id, input, randomUUID()), /Synthetic cancellation audit failure/);
      assert.deepEqual(await counts(), before);
      const read = await transportInvoiceDetails(db as never, user, second.id);
      assert.equal(read.cancellation, null); assert.ok(read.bookings.every(row => row.status === "Reserved"));
    });
    await t.test("paid or started trips prevent cancellation of the entire invoice", async () => {
      const paid = await make(), receipts = new ReceiptOperations(db as never, seq, audit, accounting);
      const receipt = await receipts.create({ transportBookingId: paid.bookings[0].id, amount: "0.01", method: "CASH" }, user, randomUUID());
      await receipts.review(receipt.id, true, user);
      const before = await counts();
      await assert.rejects(cancelTransportInvoice(db as never, accounting, audit, user, paid.id, input, randomUUID()), { status: 400 });
      assert.deepEqual(await counts(), before);
      const started = await make(); await db.transportBooking.update({ where: { id: started.bookings[1].id }, data: { status: "COMPLETED" } });
      const after = await counts();
      await assert.rejects(cancelTransportInvoice(db as never, accounting, audit, user, started.id, input, randomUUID()), { status: 400 });
      assert.deepEqual(await counts(), after);
    });
    await t.test("unexpected journals, changed cancellation evidence and disabled writes require review", async () => {
      const extra = await make();
      const ar = await db.chartOfAccount.findUniqueOrThrow({ where: { code: "1300" } }), revenue = await db.chartOfAccount.findUniqueOrThrow({ where: { code: "4400" } });
      await accounting.postJournal({ userId: user.id, date: new Date("2035-01-01"), memo: "Synthetic manual contamination", module: "transport", sourceId: extra.bookings[0].id, branchId: branch.id, kind: "MANUAL", lines: [{ accountId: ar.id, debit: "0.01", credit: 0 }, { accountId: revenue.id, debit: 0, credit: "0.01" }] });
      const before = await counts();
      await assert.rejects(cancelTransportInvoice(db as never, accounting, audit, user, extra.id, input, randomUUID()), { status: 409 }); assert.deepEqual(await counts(), before);
      const offset = await db.journalEntry.findFirstOrThrow({ where: { module: "transport", sourceId: invoice.bookings[0].id, kind: "CANCELLATION" }, include: { lines: true } });
      const line = offset.lines.find(row => row.credit.greaterThan(0))!;
      await db.journalLine.update({ where: { id: line.id }, data: { credit: line.credit.plus("0.01") } });
      await assert.rejects(transportInvoiceDetails(db as never, user, invoice.id), { status: 409 });
      await db.journalLine.update({ where: { id: line.id }, data: { credit: line.credit } });
      await db.journalEntry.update({ where: { id: offset.id }, data: { date: new Date(offset.date.getTime() + 1000) } });
      await assert.rejects(transportInvoiceDetails(db as never, user, invoice.id), { status: 409 });
      await db.journalEntry.update({ where: { id: offset.id }, data: { date: offset.date } });
      assert.ok((await transportInvoiceDetails(db as never, user, invoice.id)).cancellation);
      const old = process.env.BUSINESS_WRITES_DISABLED;
      try { process.env.BUSINESS_WRITES_DISABLED = "true"; await assert.rejects(cancelTransportInvoice(db as never, accounting, audit, user, extra.id, input, randomUUID()), { status: 503 }); } finally { if (old === undefined) delete process.env.BUSINESS_WRITES_DISABLED; else process.env.BUSINESS_WRITES_DISABLED = old; }
    });
  } finally { await db.$disconnect(); }
});
