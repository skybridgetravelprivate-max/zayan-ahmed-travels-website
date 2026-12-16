import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";
import { postServiceVoucher } from "./service-vouchers";
import { AccountingService } from "./accounting.service";
import { AuditService } from "../common/audit.service";
import { SequenceService } from "../common/sequence.service";
import type { AuthUser } from "../auth/auth.types";
import { foreignLedger } from "../reports/foreign-ledger";
import { PdfController } from "../documents/documents.controller";
import { DocumentPdfService } from "../documents/document-pdf.service";
import { FinanceController } from "./finance.controller";

const closing = (rows: Awaited<ReturnType<typeof foreignLedger>>) => { const row = rows.at(-1); assert.ok(row && "balance" in row); return row.balance; };

test("PG17 independent visa quotations preserve per-passenger rounding, parent journals and privacy", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    for (const [code, type] of [["1300", "ASSET"], ["2100", "LIABILITY"], ["4500", "REVENUE"], ["5100", "EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, type, name: "Synthetic quoted visa account" } });
    const tag = randomUUID(), branch = await db.branch.create({ data: { code: tag, name: "Synthetic quoted visa branch" } });
    const staff = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic visa operator", passwordHash: "invalid" } });
    const customer = await db.customer.create({ data: { customerNumber: tag, fullName: "Synthetic visa debtor", branchId: branch.id } });
    const supplier = await db.supplier.create({ data: { name: "Synthetic visa supplier" } });
    const user: AuthUser = { id: staff.id, email: staff.email, username: staff.username, fullName: staff.fullName, roleNames: [], isSuperAdmin: true, permissions: [], branchIds: [branch.id], defaultBranchId: branch.id };
    const seq = new SequenceService(db as never), audit = new AuditService(db as never), accounting = new AccountingService(db as never, seq, audit);
    const quote = { buying: { currency: "SAR", amount: "0.01", roe: "1.5" }, selling: { currency: "USD", amount: "0.01", roe: "2.5" } };
    const line = { description: "Synthetic visa processing", qty: 1, cost: "0.02", unitPrice: "0.03", foreignPricing: quote, visaDetails: { fullName: "Synthetic visa A", passportNo: "SYN-VISA-A", country: "Synthetic country" } };
    const body = { date: "2098-01-02", customerId: customer.id, supplierId: supplier.id, lines: [line, { ...line, visaDetails: { ...line.visaDetails, fullName: "Synthetic visa B", passportNo: "SYN-VISA-B" } },
      { ...line, cost: "3.00", unitPrice: "8.00", foreignPricing: { buying: { currency: "AED", amount: "1.00", roe: "3" }, selling: { currency: "GBP", amount: "2.00", roe: "4" } }, visaDetails: { ...line.visaDetails, fullName: "Synthetic visa C", passportNo: "SYN-VISA-C" } },
      { description: "Native processing", qty: 1, cost: "0.10", unitPrice: "0.20", visaDetails: { ...line.visaDetails, fullName: "Synthetic visa D", passportNo: "SYN-VISA-D" } },
    ] }, key = randomUUID();
    const results = await Promise.all(Array.from({ length: 4 }, () => postServiceVoucher(db as never, seq, accounting, audit, user, body, key, "VISA")));
    assert.equal(new Set(results.map(row => row.id)).size, 1);
    const invoice = results[0];
    assert.equal(invoice.lines.length, 4); assert.equal(invoice.foreignPricing, null);
    assert.equal(invoice.cost.toFixed(2), "3.14"); assert.equal(invoice.net.toFixed(2), "8.26");
    assert.equal(invoice.lines.filter(row => row.foreignPricing != null).length, 3);
    const controller = new FinanceController(db as never, seq, audit, accounting);
    const review = await controller.visaQuotationReview(invoice.id);
    assert.equal(review.invoiceNumber, invoice.invoiceNumber); assert.equal(review.lines.length, 3);
    assert.ok(review.lines.some(row => row.fullName === "Synthetic visa C"));
    assert.doesNotMatch(JSON.stringify(review), /passportNo|country|phone|requestHash|createdById|customerId|supplierId/);
    await assert.rejects(controller.visaQuotationReview("bad/id"), { status: 400 });
    await assert.rejects(controller.visaQuotationReview("missing-invoice"), { status: 404 });
    const journals = await db.journalEntry.findMany({ where: { module: "visa", sourceId: invoice.id }, include: { lines: true } });
    assert.equal(journals.length, 2);
    for (const journal of journals) { assert.equal(journal.lines.length, 8); assert.equal(journal.lines.reduce((sum, row) => sum.plus(row.debit).minus(row.credit), new Prisma.Decimal(0)).toFixed(2), "0.00"); }
    const period = { from: "2098-01-01", to: "2098-01-31" };
    const usd = await foreignLedger(db as never, "foreign-customer-ledger", { ...period, currency: "USD", partyId: customer.id });
    assert.equal(closing(usd), "0.02");
    const sar = await foreignLedger(db as never, "foreign-supplier-ledger", { ...period, currency: "SAR", partyId: supplier.id });
    assert.equal(closing(sar), "-0.02");
    const gbp = await foreignLedger(db as never, "foreign-customer-ledger", { ...period, currency: "GBP", partyId: customer.id });
    assert.equal(closing(gbp), "2.00");
    await assert.rejects(postServiceVoucher(db as never, seq, accounting, audit, user, { ...body, lines: [{ ...line, foreignPricing: { ...quote, buying: { ...quote.buying, roe: "1.50000001" } } }, ...body.lines.slice(1)] }, key, "VISA"), { status: 409 });
    const before = { invoices: await db.serviceInvoice.count({ where: { customerId: customer.id } }), journals: await db.journalEntry.count(), applications: await db.visaApplication.count({ where: { branchId: branch.id } }) };
    const broken = { log: async () => { throw new Error("Synthetic quoted visa audit failure"); } } as unknown as AuditService;
    await assert.rejects(postServiceVoucher(db as never, seq, accounting, broken, user, body, randomUUID(), "VISA"), /Synthetic quoted visa audit failure/);
    assert.deepEqual({ invoices: await db.serviceInvoice.count({ where: { customerId: customer.id } }), journals: await db.journalEntry.count(), applications: await db.visaApplication.count({ where: { branchId: branch.id } }) }, before);
    for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
      const output: string[] = [], document = { fontSize: () => document, text: (value: string) => { output.push(value); return document; } };
      const pdf = new DocumentPdfService(db as never), renderer = { parseMode: pdf.parseMode.bind(pdf), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string, string][]) => output.push(...pairs.flat()), pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => draw(document) };
      await new PdfController(db as never, renderer as never).serviceInvoice(invoice.id, mode, {} as never, { user } as never);
      assert.ok(output.includes("SYN-VISA-A") && output.includes("SYN-VISA-D"));
      assert.equal(output.includes("USD 0.01"), mode === "INCLUDED"); assert.equal(output.includes("GBP 2.00"), mode === "INCLUDED");
      for (const secret of ["SAR", "AED", "Buying ROE", "unitCost", "foreignPricing"]) assert.ok(output.every(value => !value.includes(secret)));
    }
    const firstQuoted = invoice.lines.find(row => row.foreignPricing != null)!;
    await assert.rejects(db.serviceInvoiceLine.update({ where: { id: firstQuoted.id }, data: { foreignPricing: {} } }));
    await assert.rejects(db.serviceInvoiceLine.update({ where: { id: firstQuoted.id }, data: { unitCost: "0.99" } }));
    await db.serviceInvoice.update({ where: { id: invoice.id }, data: { net: "8.27" } });
    await assert.rejects(controller.visaQuotationReview(invoice.id), /totals require review/);
    let draws = 0;
    await assert.rejects(new PdfController(db as never, { pipeA4: () => { draws++; } } as never).serviceInvoice(invoice.id, "INCLUDED", {} as never, { user } as never), /totals require review/);
    assert.equal(draws, 0);
    await db.serviceInvoice.update({ where: { id: invoice.id }, data: { net: "8.26" } });
  } finally { await db.$disconnect(); }
});
