import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";
import { postTransportInvoice, transportInvoiceDetails, transportInvoiceSubmission } from "./transport-invoices";
import { cancelTransportInvoice } from "./transport-cancellation";
import { refundTransportInvoice } from "./transport-refunds";
import { AccountingService } from "../finance/accounting.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import type { AuthUser } from "../auth/auth.types";
import { foreignLedger } from "../reports/foreign-ledger";
import { PdfController } from "../documents/documents.controller";
import { DocumentPdfService } from "../documents/document-pdf.service";

const closing = (rows: Awaited<ReturnType<typeof foreignLedger>>) => { const row = rows.at(-1); assert.ok(row && "balance" in row); return row.balance; };
test("PG17 transport quotation and unpaid reversal preserve currencies, effective dates and privacy", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    for (const [code, type] of [["1300", "ASSET"], ["2100", "LIABILITY"], ["4400", "REVENUE"], ["5100", "EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, type, name: "Synthetic quoted transport account" } });
    const tag = randomUUID(), branch = await db.branch.create({ data: { code: tag, name: "Synthetic quoted transport branch" } });
    const other = await db.branch.create({ data: { code: randomUUID(), name: "Synthetic other quoted branch" } });
    const staff = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic transport operator", passwordHash: "invalid" } });
    const customer = await db.customer.create({ data: { customerNumber: tag, fullName: "Synthetic transport debtor", branchId: branch.id } });
    const supplier = await db.supplier.create({ data: { name: "Synthetic transport supplier" } });
    const user: AuthUser = { id: staff.id, email: staff.email, username: staff.username, fullName: staff.fullName, roleNames: [], isSuperAdmin: true, permissions: [], branchIds: [branch.id], defaultBranchId: branch.id };
    const seq = new SequenceService(db as never), audit = new AuditService(db as never), accounting = new AccountingService(db as never, seq, audit);
    const quotation = { buying: { currency: "SAR", amount: "100.25", roe: "75.1234" }, selling: { currency: "USD", amount: "200.10", roe: "76.1" } };
    const trip = { customerId: customer.id, supplierId: supplier.id, pickup: "Synthetic airport", dropoff: "Synthetic hotel", tripDate: "2098-01-03", tripTime: "10:00", paxCount: 1, cost: "7531.12", sellingPrice: "15227.61", foreignPricing: quotation };
    const body = { date: "2098-01-02", trips: [trip] }, key = randomUUID();
    const results = await Promise.all(Array.from({ length: 4 }, () => postTransportInvoice(db as never, seq, accounting, audit, user, body, key)));
    assert.equal(new Set(results.map(row => row.id)).size, 1);
    const invoice = results[0], booking = invoice.bookings[0];
    assert.equal(booking.cost.toFixed(2), "7531.12"); assert.equal(booking.sellingPrice.toFixed(2), "15227.61");
    assert.equal((await transportInvoiceSubmission(db as never, user, key)).id, invoice.id);
    const period = { from: "2098-01-01", to: "2098-01-31" };
    assert.equal(closing(await foreignLedger(db as never, "foreign-customer-ledger", { ...period, currency: "USD", partyId: customer.id })), "200.10");
    assert.equal(closing(await foreignLedger(db as never, "foreign-supplier-ledger", { ...period, currency: "SAR", partyId: supplier.id })), "-100.25");
    await assert.rejects(postTransportInvoice(db as never, seq, accounting, audit, user, { ...body, trips: [{ ...trip, foreignPricing: { ...quotation, buying: { ...quotation.buying, roe: "75.12339999" } } }] }, key), { status: 409 });
    await assert.rejects(transportInvoiceDetails(db as never, { ...user, isSuperAdmin: false, branchIds: [other.id], defaultBranchId: other.id }, invoice.id));
    const print = async (id: string, mode: "INCLUDED" | "EXCLUDED") => {
      const output: string[] = [], document = { fontSize: () => document, text: (value: string) => { output.push(value); return document; } };
      const pdf = new DocumentPdfService(db as never), renderer = { parseMode: pdf.parseMode.bind(pdf), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string, string][]) => output.push(...pairs.flat()), pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => draw(document) };
      await new PdfController(db as never, renderer as never).transportInvoice(id, mode, {} as never, { user } as never);
      return output;
    };
    for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
      const output = await print(invoice.id, mode);
      assert.equal(output.includes("USD 200.10"), mode === "INCLUDED");
      assert.ok(output.every(value => !value.includes("SAR") && !value.includes("7531.12") && !value.includes("75.1234")));
    }
    await assert.rejects(refundTransportInvoice(db as never, accounting, audit, user, invoice.id, { reason: "Synthetic quoted settlement", method: "CASH", reviewed: true, supplierCreditReviewed: true, lines: [{ bookingId: booking.id, paid: "0", cost: "7531.12", customerFee: "0", supplierFee: "0" }] }, randomUUID()), /currency settlement/);
    const fail = new AuditService(db as never);
    fail.log = async () => { throw new Error("Synthetic quoted cancellation audit failure"); };
    const counts = { journals: await db.journalEntry.count(), audits: await db.auditLog.count() };
    await assert.rejects(cancelTransportInvoice(db as never, accounting, fail, user, invoice.id, { reason: "Synthetic rollback", reviewed: true }, randomUUID()), /Synthetic quoted cancellation audit failure/);
    assert.deepEqual({ journals: await db.journalEntry.count(), audits: await db.auditLog.count() }, counts);
    assert.equal((await db.transportBooking.findUniqueOrThrow({ where: { id: booking.id } })).status, "Reserved");
    const cancellationKey = randomUUID(), request = { reason: "Synthetic quotation cancellation", reviewed: true };
    const cancelled = await Promise.all(Array.from({ length: 4 }, () => cancelTransportInvoice(db as never, accounting, audit, user, invoice.id, request, cancellationKey)));
    assert.equal(cancelled[0].cancellation?.accountingDate, "2098-01-02T00:00:00.000Z");
    assert.equal((await transportInvoiceSubmission(db as never, user, key)).cancellation?.reason, request.reason);
    const journals = await db.journalEntry.findMany({ where: { module: "transport", sourceId: booking.id }, include: { lines: true } });
    assert.equal(journals.length, 4);
    for (const journal of journals) { assert.equal(journal.date.toISOString(), "2098-01-02T00:00:00.000Z"); assert.equal(journal.lines.reduce((sum, line) => sum.plus(line.debit).minus(line.credit), new Prisma.Decimal(0)).toFixed(2), "0.00"); assert.ok(journal.lines.every(line => line.foreignPricing != null)); }
    assert.equal(closing(await foreignLedger(db as never, "foreign-customer-ledger", { ...period, currency: "USD", partyId: customer.id })), "0.00");
    assert.equal(closing(await foreignLedger(db as never, "foreign-supplier-ledger", { ...period, currency: "SAR", partyId: supplier.id })), "0.00");
    assert.equal(closing(await foreignLedger(db as never, "foreign-customer-ledger", { from: "2097-12-31", to: "2097-12-31", currency: "USD", partyId: customer.id })), "0.00");
    const priced = await print(invoice.id, "INCLUDED"); assert.ok(priced.includes("Accounting offset (UTC)") && priced.includes("2098-01-02T00:00:00.000Z"));
    const offset = journals.find(row => row.kind === "CANCELLATION")!, line = offset.lines[0];
    const metadata = line.foreignPricing;
    await db.journalLine.update({ where: { id: line.id }, data: { foreignPricing: Prisma.DbNull } });
    await assert.rejects(transportInvoiceDetails(db as never, user, invoice.id), { status: 409 });
    await db.journalLine.update({ where: { id: line.id }, data: { foreignPricing: metadata as Prisma.InputJsonValue } });
    assert.ok((await transportInvoiceDetails(db as never, user, invoice.id)).cancellation);
    await assert.rejects(db.transportBooking.update({ where: { id: booking.id }, data: { foreignPricing: {} } }));
    const largeTrip = { ...trip, cost: "0", sellingPrice: "6000000000000000.01", foreignPricing: { buying: { currency: "PKR", amount: "0", roe: "1" }, selling: { currency: "PKR", amount: "6000000000000000.01", roe: "1" } } };
    const large = await postTransportInvoice(db as never, seq, accounting, audit, user, { ...body, trips: [largeTrip, largeTrip] }, randomUUID());
    assert.ok((await print(large.id, "INCLUDED")).includes("Invoice total: 12000000000000000.02"));
    await cancelTransportInvoice(db as never, accounting, audit, user, large.id, request, randomUUID());
  } finally { await db.$disconnect(); }
});
