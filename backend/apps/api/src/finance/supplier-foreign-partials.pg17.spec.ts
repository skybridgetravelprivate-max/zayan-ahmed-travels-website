import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { once } from "node:events";
import { PrismaClient, Prisma } from "@prisma/client";
import { SupplierForeignPartials, supplierPartialJournal } from "./supplier-foreign-partials";
import { SupplierForeignSettlements } from "./supplier-foreign-settlements";
import { postServiceVoucher } from "./service-vouchers";
import { postPackageVoucher } from "../umrah/package-vouchers";
import { postTransportInvoice } from "../workflows/transport-invoices";
import { postTicketVoucher } from "../workflows/ticket-vouchers";
import { ReservationService } from "../reservation/reservation.service";
import { AccountingService } from "./accounting.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { ReportsService } from "../reports/reports.service";
import { FinanceController } from "./finance.controller";
import { PdfController } from "../documents/documents.controller";
import { DocumentPdfService } from "../documents/document-pdf.service";
import type { AuthUser } from "../auth/auth.types";
import { readForeignPartialAllocationPricing } from "../../../../packages/config/foreign-partial-allocation.cjs";
import { foreignLinePricing } from "../../../../packages/config/foreign-pricing.cjs";
import { ForeignSettlements } from "./foreign-settlements";
import { ForeignInvoiceRefunds } from "../workflows/foreign-invoice-refunds";

test("PG17 partial supplier payments: exact residuals, actual cash, immutable chains and six source families", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    for (const [amount, rate] of [["0.03", "6"], ["900719925474099.99", "1.00000001"], ["9999999999999999.99", "75.12345678"], ["10000000000000.01", "999999999.99999999"]]) {
      const expected = foreignLinePricing({ currency: "SAR", amount, roe: rate, action: "DIVIDE" });
      const values = await db.$queryRaw<{ value: Prisma.Decimal }[]>`SELECT div(${amount}::numeric*100*100000000+div(${rate}::numeric*100000000,2),${rate}::numeric*100000000)*0.01 AS value`;
      assert.equal(values[0].value.toFixed(2), expected.baseAmount);
    }
    for (const [code, type] of [["1100", "ASSET"], ["1200", "ASSET"], ["1300", "ASSET"], ["2100", "LIABILITY"], ["4100", "REVENUE"], ["4200", "REVENUE"], ["4300", "REVENUE"], ["4400", "REVENUE"], ["4500", "REVENUE"], ["4600", "REVENUE"], ["5100", "EXPENSE"], ["4996", "REVENUE"], ["5996", "EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, type, name: "Synthetic partial settlement account" } });
    const tag = randomUUID(), branch = await db.branch.create({ data: { code: tag, name: "Synthetic partial branch" } }), other = await db.branch.create({ data: { code: "other-" + tag, name: "Synthetic other branch" } });
    const user = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic partial operator", passwordHash: "invalid" } });
    const customer = await db.customer.create({ data: { customerNumber: tag, fullName: "Synthetic customer", branchId: branch.id } }), supplier = await db.supplier.create({ data: { name: "Synthetic partial supplier" } });
    const actor = { id: user.id, isSuperAdmin: true, defaultBranchId: branch.id } as AuthUser;
    const seq = new SequenceService(db as never), audit = new AuditService(db as never), acc = new AccountingService(db as never, seq, audit);
    const service = new SupplierForeignPartials(db as never, seq, audit, acc), full = new SupplierForeignSettlements(db as never, seq, audit, acc), reports = new ReportsService(db as never, acc), finance = new FinanceController(db as never, seq, audit, acc);
    const gain = await db.chartOfAccount.findUniqueOrThrow({ where: { code: "4996" } }), loss = await db.chartOfAccount.findUniqueOrThrow({ where: { code: "5996" } });
    const q = { buying: { currency: "SAR", amount: "10", roe: "75" }, selling: { currency: "USD", amount: "100", roe: "125" } }, common = { date: "2067-01-01", customerId: customer.id, supplierId: supplier.id };
    const make = () => postServiceVoucher(db as never, seq, acc, audit, actor, { ...common, foreignPricing: q, lines: [{ description: "Synthetic invoice", qty: 1, cost: "750", unitPrice: "12500" }] }, randomUUID(), "GENERAL");
    const invoice = await make(), query = { supplierId: supplier.id, branchId: branch.id, currency: "SAR" };
    let candidate = (await service.candidates(query, actor)).rows[0];
    assert.equal(candidate.remainingNativeAmount, "10.00");
    const body = { supplierId: supplier.id, branchId: branch.id, lineId: candidate.lineId, reviewToken: candidate.reviewToken, date: "2067-01-02", nativeAmount: "4", roe: "80", method: "BANK", fxAccountId: loss.id, reviewed: true };
    const before = await finance.cashFlow({ from: body.date, to: body.date }), request = "partial-" + tag;
    const attempts = await Promise.all(Array.from({ length: 4 }, () => service.post(actor, body, request)));
    assert.equal(new Set(attempts.map(r => r.id)).size, 1);
    const first = attempts[0];
    assert.equal(first.bookedPKR, "300.00"); assert.equal(first.paidPKR, "320.00"); assert.equal(first.lossPKR, "20.00"); assert.equal(first.remainingNativeAmount, "6.00"); assert.equal(first.remainingBookedPKR, "450.00");
    assert.deepEqual(await service.submission(actor, request), first);
    const pdfOutput: string[] = [], fakeDoc = { fontSize: () => fakeDoc, moveDown: () => fakeDoc, text: (s: string) => { pdfOutput.push(s); return fakeDoc; } };
    const pdf = { writeKV: (_doc: unknown, rows: [string, string][]) => pdfOutput.push(...rows.flat()), pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => draw(fakeDoc) };
    const pdfController = new PdfController(db as never, pdf as never);
    await pdfController.supplierForeignPartial(first.id, {} as never, { user: actor } as never);
    assert.ok(pdfOutput.includes("320.00")); assert.ok(pdfOutput.includes("SAR 6.00")); assert.ok(pdfOutput.includes("450.00"));
    const priorPdfLength = pdfOutput.length;
    await assert.rejects(pdfController.supplierForeignPartial(first.id, {} as never, { user: { ...actor, isSuperAdmin: false } } as never), { status: 404 });
    await assert.rejects(pdfController.supplierForeignPartial("sfp_" + "b".repeat(64), {} as never, { user: actor } as never), { status: 404 });
    assert.equal(pdfOutput.length, priorPdfLength);
    const chunks: Buffer[] = [], headers = new Map<string, string>();
    const response = Object.assign(new Writable({ write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); } }), { setHeader(name: string, value: string) { headers.set(name.toLowerCase(), String(value)); } });
    const finished = once(response, "finish");
    await new PdfController(db as never, new DocumentPdfService(db as never)).supplierForeignPartial(first.id, response as never, { user: actor } as never);
    await finished;
    assert.equal(headers.get("content-type"), "application/pdf"); assert.equal(headers.get("cache-control"), "private, no-store");
    assert.equal(Buffer.concat(chunks).subarray(0, 5).toString(), "%PDF-"); assert.ok(Buffer.concat(chunks).length > 1000);
    await assert.rejects(service.post(actor, { ...body, nativeAmount: "5" }, request), { status: 409 });
    await assert.rejects(service.post(actor, body, randomUUID()), { status: 409 });
    await assert.rejects(service.candidates(query, { ...actor, isSuperAdmin: false }), { status: 403 });
    await assert.rejects(service.details({ ...actor, isSuperAdmin: false }, first.id), { status: 403 });
    assert.equal((await full.candidates(query, actor)).rows.length, 0);
    let ledger = await reports.run("foreign-supplier-ledger", { from: "2067-01-01", to: body.date, currency: "SAR", partyId: supplier.id });
    assert.equal(ledger.rows.at(-1)?.balance, "-6.00"); // Existing reports use debit-minus-credit, including payables.
    const rawFirst = await db.supplierForeignPartialPayment.findUniqueOrThrow({ where: { id: first.id } });
    await assert.rejects(db.payment.update({ where: { id: rawFirst.paymentId }, data: { amount: "1" } }));
    await assert.rejects(db.supplierForeignPartialPayment.delete({ where: { id: first.id } }));
    await assert.rejects(db.journalLine.update({ where: { id: candidate.lineId }, data: { memo: "tamper" } }));
    await assert.rejects(db.journalLine.create({ data: { journalId: rawFirst.journalId, accountId: loss.id, debit: "1", credit: "0" } }));
    await assert.rejects(db.serviceInvoice.update({ where: { id: invoice.id }, data: { status: "CANCELLED" } }));
    await assert.rejects(db.serviceInvoiceLine.updateMany({ where: { invoiceId: invoice.id }, data: { description: "changed" } }));
    // A direct SQL allocation with a valid journal but stale cumulative proof must fail at COMMIT.
    const initialQuote = readForeignPartialAllocationPricing(rawFirst.pricing);
    const original = await db.journalLine.findUniqueOrThrow({ where: { id: candidate.lineId } });
    await assert.rejects(acc.postJournal({ userId: user.id, branchId: branch.id, date: new Date(body.date), kind: "PAYMENT", module: "supplier-foreign-partial", sourceId: randomUUID(), memo: "Synthetic unowned partial journal", lines: supplierPartialJournal(initialQuote, original.accountId, supplier.id, rawFirst.cashAccountId, loss.id) }));
    await assert.rejects(db.$transaction(async tx => {
      const id = "forged-" + randomUUID();
      const j = await acc.postJournal({ db: tx, userId: user.id, branchId: branch.id, date: new Date(body.date), kind: "PAYMENT", module: "supplier-foreign-partial", sourceId: id, memo: "Synthetic stale proof", lines: supplierPartialJournal(initialQuote, original.accountId, supplier.id, rawFirst.cashAccountId, loss.id) });
      const p = await tx.payment.create({ data: { paymentNo: id, supplierId: supplier.id, branchId: branch.id, date: new Date(body.date), method: "BANK", amount: "320", journalId: j.id } });
      await tx.supplierForeignPartialPayment.create({ data: { ...rawFirst, pricing: initialQuote, id, settlementNumber: id, position: 2, previousId: first.id, journalId: j.id, paymentId: p.id } });
      await audit.log({ db: tx, userId: user.id, entity: "SupplierForeignPartialPayment", entityId: id, action: "POST_SUPPLIER_FOREIGN_PARTIAL", after: { fingerprint: rawFirst.fingerprint } });
    }));
    candidate = (await service.candidates(query, actor)).rows[0];
    const next = { ...body, reviewToken: candidate.reviewToken, nativeAmount: "6", roe: "70", fxAccountId: gain.id };
    const counts = async () => [await db.supplierForeignPartialPayment.count(), await db.payment.count(), await db.journalEntry.count()];
    const baseline = await counts();
    await assert.rejects(new SupplierForeignPartials(db as never, seq, { log: async () => { throw Error("Synthetic audit failure"); } } as never, acc).post(actor, next, randomUUID()));
    assert.deepEqual(await counts(), baseline);
    for (const change of [{ nativeAmount: "6.01" }, { date: "2067-01-01" }, { branchId: other.id }, { fxAccountId: loss.id }, { roe: "0" }]) await assert.rejects(service.post(actor, { ...next, ...change }, randomUUID()));
    const flag = process.env.BUSINESS_WRITES_DISABLED;
    try { process.env.BUSINESS_WRITES_DISABLED = "true"; await assert.rejects(service.post(actor, next, randomUUID()), { status: 503 }); }
    finally { if (flag === undefined) delete process.env.BUSINESS_WRITES_DISABLED; else process.env.BUSINESS_WRITES_DISABLED = flag; }
    const final = await service.post(actor, next, randomUUID());
    assert.equal(final.bookedPKR, "450.00"); assert.equal(final.paidPKR, "420.00"); assert.equal(final.gainPKR, "30.00"); assert.equal(final.complete, true); assert.equal(final.remainingNativeAmount, "0.00"); assert.equal(final.remainingBookedPKR, "0.00");
    assert.equal((await service.candidates(query, actor)).rows.length, 0);
    const after = await finance.cashFlow({ from: body.date, to: body.date }); assert.equal(new Prisma.Decimal(after.outflows).minus(before.outflows).toFixed(2), "740.00");
    ledger = await reports.run("foreign-supplier-ledger", { from: "2067-01-01", to: body.date, currency: "SAR", partyId: supplier.id }); assert.equal(ledger.rows.at(-1)?.balance, "0.00");
    // Rounded zero-book residuals still clear native units through valid cumulative quote legs.
    const tiny = { buying: { currency: "SAR", amount: "0.04", roe: "0.5" }, selling: { currency: "USD", amount: "1", roe: "1" } };
    await postServiceVoucher(db as never, seq, acc, audit, actor, { ...common, foreignPricing: tiny, lines: [{ description: "Synthetic cent residual", qty: 1, cost: "0.02", unitPrice: "1" }] }, randomUUID(), "GENERAL");
    const cent = (await service.candidates(query, actor)).rows[0];
    const one = await service.post(actor, { ...body, lineId: cent.lineId, reviewToken: cent.reviewToken, nativeAmount: "0.03", roe: "1", fxAccountId: loss.id }, randomUUID());
    assert.equal(one.bookedPKR, "0.02");
    const centLast = (await service.candidates(query, actor)).rows[0];
    const two = await service.post(actor, { ...body, lineId: centLast.lineId, reviewToken: centLast.reviewToken, nativeAmount: "0.01", roe: "1", fxAccountId: loss.id }, randomUUID());
    assert.equal(two.bookedPKR, "0.00"); assert.equal(two.complete, true);
    const hotel = await db.hotel.create({ data: { hotelNumber: tag, name: "Synthetic hotel", city: "Makkah", country: "Saudi Arabia" } });
    await new ReservationService(db as never, seq, audit, acc).createInvoice(actor, { date: common.date, customerId: customer.id, stays: [{ hotelId: hotel.id, supplierId: supplier.id, checkIn: "2067-02-01", nights: 1, rooms: 1, occupancy: 2, foreignNightlyPricing: q }] }, randomUUID());
    await postServiceVoucher(db as never, seq, acc, audit, actor, { ...common, lines: [{ description: "Synthetic visa", qty: 1, cost: "750", unitPrice: "12500", foreignPricing: q, visaDetails: { fullName: "Synthetic passenger", passportNo: "SYN-PARTIAL", country: "Synthetic" } }] }, randomUUID(), "VISA");
    await postPackageVoucher(db as never, seq, audit, acc, actor, { date: common.date, customerId: customer.id, components: [{ kind: "HOTEL", description: "Synthetic package", qty: 1, buying: "750", selling: "12500", supplierId: supplier.id, foreignPricing: q }] }, randomUUID());
    await postTransportInvoice(db as never, seq, acc, audit, actor, { date: common.date, trips: [{ customerId: customer.id, supplierId: supplier.id, pickup: "Synthetic airport", dropoff: "Synthetic hotel", tripDate: "2067-02-01", tripTime: "10:00", paxCount: 1, cost: "750", sellingPrice: "12500", foreignPricing: q }] }, randomUUID());
    await postTicketVoucher(db as never, seq, acc, audit, actor, { date: common.date, branchId: branch.id, tickets: [{ ticketNumber: randomUUID(), customerId: customer.id, supplierId: supplier.id, net: "12500", cost: "750", foreignPricing: q }] }, randomUUID());
    const families = (await service.candidates(query, actor)).rows; assert.equal(families.length, 5);
    for (const row of families) {
      const partial = await service.post(actor, { ...body, lineId: row.lineId, reviewToken: row.reviewToken, nativeAmount: "1", roe: "75", fxAccountId: undefined }, randomUUID());
      assert.equal(partial.remainingNativeAmount, "9.00");
      const updated = (await service.candidates(query, actor)).rows.find(r => r.lineId === row.lineId)!;
      const done = await service.post(actor, { ...body, lineId: row.lineId, reviewToken: updated.reviewToken, nativeAmount: "9", roe: "75", fxAccountId: undefined }, randomUUID());
      assert.equal(done.complete, true);
    }
    assert.equal((await service.candidates(query, actor)).rows.length, 0);
    assert.ok((await service.history(actor, {})).total >= 14);
    await make();
    const concurrent = (await service.candidates(query, actor)).rows[0];
    const concurrentBody = { ...body, lineId: concurrent.lineId, reviewToken: concurrent.reviewToken, nativeAmount: "1", roe: "75", fxAccountId: undefined };
    const competing = await Promise.allSettled([service.post(actor, concurrentBody, randomUUID()), service.post(actor, concurrentBody, randomUUID())]);
    assert.equal(competing.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(competing.filter(r => r.status === "rejected").length, 1);
    const remaining = (await service.candidates(query, actor)).rows[0];
    assert.equal(remaining.remainingNativeAmount, "9.00");
    await service.post(actor, { ...concurrentBody, reviewToken: remaining.reviewToken, nativeAmount: "9" }, randomUUID());
    // A previously refunded source cannot acquire a new partial supplier payment, even through raw SQL.
    const closedCustomer = await db.customer.create({ data: { customerNumber: "closed-" + tag, fullName: "Synthetic closed invoice customer", branchId: branch.id } });
    const closedSupplier = await db.supplier.create({ data: { name: "Synthetic closed invoice supplier" } });
    const closedInvoice = await postServiceVoucher(db as never, seq, acc, audit, actor, { ...common, date: "2004-01-01", customerId: closedCustomer.id, supplierId: closedSupplier.id, foreignPricing: q, lines: [{ description: "Synthetic closed source", qty: 1, cost: "750", unitPrice: "12500" }] }, randomUUID(), "GENERAL");
    const settlements = new ForeignSettlements(db as never, seq, audit, acc), refunds = new ForeignInvoiceRefunds(db as never, seq, audit, acc);
    const open = await settlements.candidates({ customerId: closedCustomer.id, branchId: branch.id, currency: "USD" }, actor);
    await settlements.post(actor, { customerId: closedCustomer.id, branchId: branch.id, currency: "USD", date: "2004-01-02", roe: "125", method: "CASH", reviewed: true, lines: open.rows.map(r => ({ lineId: r.lineId, reviewToken: r.reviewToken })) }, randomUUID());
    const preview = await refunds.preview(actor, "invoice", closedInvoice.id);
    await refunds.post(actor, "invoice", closedInvoice.id, { date: "2004-01-03", reason: "Synthetic closed source", method: "BANK", reviewed: true, supplierCreditReviewed: true, lines: preview.rows.map(r => ({ allocationId: r.allocationId, reviewToken: r.reviewToken, customerFeeNative: "0", supplierFeeNative: "0", refundROE: "125" })) }, randomUUID());
    const closedLine = await db.journalLine.findFirstOrThrow({ where: { partyType: "supplier", partyId: closedSupplier.id, journal: { sourceId: closedInvoice.id, kind: "COST" }, credit: { gt: 0 } } });
    await assert.rejects(db.$transaction(async tx => {
      const id = "closed-forgery-" + randomUUID();
      const j = await acc.postJournal({ db: tx, userId: user.id, branchId: branch.id, date: new Date("2004-01-04"), kind: "PAYMENT", module: "supplier-foreign-partial", sourceId: id, memo: "Synthetic closed source rejection", lines: supplierPartialJournal(initialQuote, closedLine.accountId, closedSupplier.id, rawFirst.cashAccountId, loss.id) });
      const p = await tx.payment.create({ data: { paymentNo: id, supplierId: closedSupplier.id, branchId: branch.id, date: new Date("2004-01-04"), method: "BANK", amount: "320", journalId: j.id } });
      await tx.supplierForeignPartialPayment.create({ data: { ...rawFirst, id, settlementNumber: id, supplierId: closedSupplier.id, originalJournalLineId: closedLine.id, sourceReference: closedInvoice.invoiceNumber, date: new Date("2004-01-04"), pricing: initialQuote, position: 1, previousId: null, journalId: j.id, paymentId: p.id } });
    }), /Original supplier source is closed/);
  } finally { await db.$disconnect(); }
});
