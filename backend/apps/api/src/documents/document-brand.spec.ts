import {inflateSync} from "node:zlib";
import {protectedDocumentFamilies, type ProtectedDocumentFamily, defaultDocumentLayout} from "../../../../packages/config/document-layout.cjs";
import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PassThrough } from "node:stream";
import { finished } from "node:stream/promises";
import { DocumentPdfService,drawQuotation,drawProtectedBody } from "./document-pdf.service";
import { authorizeDocumentOwner } from "./document-scope";
import type { AuthUser } from "../auth/auth.types";
import { bookingDocumentUrl, bookingFieldSection } from "../../../../../src/lib/booking-presentation";
import { PdfController } from "./documents.controller";

test("cancelled service invoices show no collectible balance while retaining the original receipt history", async () => {
  const { Prisma } = await import("@prisma/client");
  for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
    const output: string[] = [], doc = { fontSize: () => doc, text: (value: string) => { output.push(value); return doc; } }, pdf = new DocumentPdfService({} as never);
    const renderer = { parseMode: pdf.parseMode.bind(pdf), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string,string][]) => output.push(...pairs.flat()), pipeA4: (_res: unknown, _name: string, _mode: string, draw: (document: unknown) => void) => draw(doc) };
    const invoice = { status: "CANCELLED", kind: "GENERAL", invoiceNumber: "INV-CANCELLED", date: new Date("2003-01-01"), customer: { fullName: "Synthetic customer" }, lines: [], sellingPrice: new Prisma.Decimal("123.45"), net: new Prisma.Decimal("123.45"), paid: new Prisma.Decimal("23.45"), tax: new Prisma.Decimal(0), discount: new Prisma.Decimal(0) };
    await new PdfController({ serviceInvoice: { findUnique: async () => invoice } } as never, renderer as never).serviceInvoice("synthetic", mode, {} as never, { user: { isSuperAdmin: true } } as never);
    assert.ok(output.some(text => text.includes("CANCELLED")));
    assert.ok(!output.some(text => text.includes("Balance: 100.00")));
    assert.equal(output.includes("Balance: 0.00"), mode === "INCLUDED");
    assert.equal(output.includes("Paid: 23.45"), mode === "INCLUDED");
  }
});
test("financial action PDF refuses scoped staff before any proof or document access", async () => {
  await assert.rejects(new PdfController({} as never, {} as never).financialAction("fac_" + "a".repeat(64), "INCLUDED", {} as never, { user: { isSuperAdmin: false } } as never), { status: 403 });
});

// These document fixtures represent independent, unlinked bookings.
function unlinkedPackageDb(db: Record<string, unknown> = {}) {
  const decorate = (tx: Record<string, unknown>) => ({ ...tx, packageComponentLink: { findFirst: async () => null } });
  return { $transaction: async (run: (tx: unknown) => Promise<unknown>) => typeof db.$transaction === "function"
    ? db.$transaction((tx: Record<string, unknown>) => run(decorate(tx))) : run(decorate(db)) };
}

test("branded PDF retains privacy headers, safe filename and valid output", async () => {
  const headers: Record<string, unknown> = {};
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on("data", chunk => chunks.push(chunk));
  const response = Object.assign(stream, { setHeader: (name: string, value: unknown) => { headers[name] = value; } });
  const service = new DocumentPdfService({ companySettings: { findFirst: async () => null } } as never);
  await service.pipeA4(response as never, 'test"\r\nrecord', "EXCLUDED", doc => service.writeKV(doc, [["Reference", "SYNTHETIC"]]));
  await finished(stream);
  assert.match(Buffer.concat(chunks).toString("latin1"), /^%PDF/);
  assert.equal(headers["Cache-Control"], "private, no-store");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.doesNotMatch(String(headers["Content-Disposition"]), /[\r\n]/);
});
test("PDF settings failures are returned to the controller before response headers", async () => {
  const service = new DocumentPdfService({ companySettings: { findFirst: async () => { throw new Error("settings unavailable"); } } } as never);
  await assert.rejects(service.pipeA4({ setHeader: () => assert.fail("headers sent") } as never, "test", "INCLUDED", () => {}), /settings unavailable/);
});
test("price exclusion and supplier confidentiality remain enforced", () => {
  const service = new DocumentPdfService({} as never);
  const lines = [{ label: "Total", value: "100" }, { label: "Supplier cost", value: "50" }, { label: "Profit", value: "50" }];
  assert.deepEqual(service.customerLines("EXCLUDED", lines), []);
  assert.deepEqual(service.customerLines("INCLUDED", lines), [lines[0]]);
});
test("visa document ownership requires view permission and the authorized branch", async () => {
  const user = { isSuperAdmin: false, branchIds: ["a"], permissions: ["visa.view"] } as AuthUser;
  const db = (branchId: string) => ({ visaApplication: { findUnique: async () => ({ id: "v", branchId }) } });
  await authorizeDocumentOwner(db("a") as never, user, "visaApplication", "v");
  await assert.rejects(authorizeDocumentOwner(db("b") as never, user, "visaApplication", "v"));
  await assert.rejects(authorizeDocumentOwner(db("a") as never, { ...user, permissions: [] }, "visaApplication", "v"));
});
test("print links are allowlisted and form grouping retains field ownership", () => {
  assert.equal(bookingDocumentUrl("users", "a", true), null);
  assert.equal(bookingDocumentUrl("umrah-bookings", "a/b", false), "/api/v1/pdf/umrah-booking/a%2Fb?mode=EXCLUDED");
  assert.equal(bookingFieldSection("customerId"), "Customer & travellers");
  assert.equal(bookingFieldSection("sellingPrice"), "Pricing & payment");
});
test("new booking summaries authorize owners before fetching printable details", async () => {
  const user = { isSuperAdmin: false, branchIds: ["a"], permissions: ["transport.view", "visa.view"] } as AuthUser;
  let draws = 0;
  const pdf = { parseMode: () => "INCLUDED", pipeA4: () => { draws++; } };
  const db = { transportBooking: { findUnique: async () => ({ id: "t", branchId: "b" }) }, visaApplication: { findUnique: async () => ({ id: "v", branchId: "b" }) } };
  const controller = new PdfController({ ...db, ...unlinkedPackageDb(db) } as never, pdf as never);
  await assert.rejects(controller.transportBooking("t", "INCLUDED", {} as never, { user } as never));
  await assert.rejects(controller.visaApplication("v", {} as never, { user } as never));
  assert.equal(draws, 0);
});


test("quotation PDF identifies its stored currency in included and excluded modes", async () => {
  for (const currency of ["PKR", "USD"]) {
    for (const mode of ["INCLUDED", "EXCLUDED"]) {
      const quotation = {
        id: "q", quotationNumber: "SYN-Q", currency, branchId: null,
        issuedAt: new Date("2026-11-05"), customer: null, items: [],
        sellingTotal: { toFixed: () => "500000.50" },
        discount: { toFixed: () => "0.00" }, tax: { toFixed: () => "0.00" },
        net: { toFixed: () => "500000.50" },
      };
      const values: string[][] = [];
      const doc = { fontSize() { return this; }, text() { return this; }, moveDown() {} };
      const pdf = {
        parseMode: (value: string) => value,
        pipeA4: (_res: unknown, _reference: string, _mode: string, draw: (document: unknown) => void) => draw(doc),
        writeKV: (_doc: unknown, rows: string[][]) => values.push(...rows),
        customerLines: () => [],
      };
      const controller = new PdfController({ quotation: { findUnique: async () => quotation } } as never, pdf as never);
      await controller.quotation("q", mode, {} as never, { user: { isSuperAdmin: true } } as never);
      assert.ok(values.some(([label, value]) => label === "Currency" && value === currency));
    }
  }
});


test("ticket PDF includes versioned flights in both price modes and omits supplier costs", async () => {
  const itinerary = { version: 1, flights: [{ flightNumber: "SYN-FLIGHT", from: "ISB", to: "DOH", departureAt: "2035-01-02T10:00:00Z", arrivalAt: "2035-01-02T12:00:00Z" }] };
  const user = { isSuperAdmin: true, permissions: ["ticket.view"], branchIds: [] } as unknown as AuthUser;
  for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
    const output: string[] = [];
    const document = { fontSize: () => document, text: (value: string) => { output.push(value); return document; } };
    const pdf = new DocumentPdfService({} as never);
    const renderer = { parseMode: (value: string) => pdf.parseMode(value), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string, string][]) => { output.push(...pairs.flat()); }, pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => draw(document) };
    const db = { ticketSale: { findUnique: async () => ({ ticketNumber: "SYN-TICKET", sectors: itinerary, currency: "PKR", fare: "100.25", tax: "0.00", net: "100.25", paidAmount: "0.00", cost: "987654.32" }) } };
    await new PdfController({ ...db, ...unlinkedPackageDb(db) } as never, renderer as never).ticketInvoice("ticket", mode, {} as never, { user } as never);
    assert.ok(output.some(line => line.includes("SYN-FLIGHT | ISB -> DOH")));
    assert.ok(output.includes("2035-01-02 10:00:00 UTC"));
    assert.equal(output.some(line => line.includes("100.25")), mode === "INCLUDED");
    assert.ok(output.every(line => !line.includes("987654.32")));
  }
});


test("ticket quotation PDF exposes only selling quotation and rejects inconsistent evidence before output", async () => {
  const { Prisma } = await import("@prisma/client");
  const { foreignPricing } = await import("../../../../packages/config/foreign-pricing.cjs");
  const quotation = foreignPricing({ buying: { currency: "SAR", amount: "100.25", roe: "75.1234" }, selling: { currency: "USD", amount: "200.10", roe: "76.1" } });
  const user = { isSuperAdmin: true, permissions: ["ticket.view"], branchIds: [] } as unknown as AuthUser;
  for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
    const output: string[] = [];
    const document = { fontSize: () => document, text: (value: string) => { output.push(value); return document; } };
    const pdf = new DocumentPdfService({} as never); let draws = 0;
    const renderer = { parseMode: pdf.parseMode.bind(pdf), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string, string][]) => output.push(...pairs.flat()), pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => { draws++; return draw(document); } };
    const ticket = { ticketNumber: "SYN-FX", sectors: null, currency: "PKR", foreignPricing: quotation, fare: new Prisma.Decimal(0), tax: new Prisma.Decimal(0), net: new Prisma.Decimal("15227.61"), cost: new Prisma.Decimal("7531.12"), paidAmount: new Prisma.Decimal(0) };
    const controller = new PdfController({ ...unlinkedPackageDb(), ticketSale: { findUnique: async () => ticket } } as never, renderer as never);
    await controller.ticketInvoice("ticket", mode, {} as never, { user } as never);
    assert.equal(output.includes("USD 200.10"), mode === "INCLUDED");
    assert.equal(output.includes("76.1"), mode === "INCLUDED");
    for (const secret of ["SAR", "100.25", "75.1234", "7531.12"]) assert.ok(output.every(value => !value.includes(secret)));
    ticket.net = new Prisma.Decimal("1.00");
    await assert.rejects(controller.ticketInvoice("ticket", mode, {} as never, { user } as never));
    assert.equal(draws, 1);
  }
});

test("visa financial invoice prints passenger snapshots in both price modes without buying costs", async () => {
  const { Prisma } = await import("@prisma/client");
  for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
    const output: string[] = [];
    const document = { fontSize: () => document, text: (value: string) => { output.push(value); return document; } };
    const pdf = new DocumentPdfService({} as never);
    const renderer = { parseMode: pdf.parseMode.bind(pdf), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string, string][]) => { output.push(...pairs.flat()); }, pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => draw(document) };
    const amount = new Prisma.Decimal("123.45");
    const db = { serviceInvoice: { findUnique: async () => ({ kind: "VISA", invoiceNumber: "VSI-SYNTHETIC", date: new Date("2035-01-02"), customer: { fullName: "Synthetic customer" }, lines: [{ description: "Visa processing", qty: 1, unitPrice: amount, amount, unitCost: new Prisma.Decimal("98765.43"), visaDetails: { applicationNo: "SYN-APPLICATION", fullName: "Synthetic passenger", passportNo: "SYN-PASSPORT", country: "Synthetic country" } }], sellingPrice: amount, tax: new Prisma.Decimal(0), discount: new Prisma.Decimal(0), net: amount, paid: new Prisma.Decimal(0) }) } };
    await new PdfController({ ...db, ...unlinkedPackageDb(db) } as never, renderer as never).serviceInvoice("synthetic", mode, {} as never, { user: { isSuperAdmin: true } } as never);
    assert.ok(output.includes("SYN-PASSPORT"));
    assert.ok(output.includes("SYN-APPLICATION"));
    assert.ok(output.some(value => value.includes("does not issue or verify a visa")));
    assert.equal(output.some(value => value.includes("123.45")), mode === "INCLUDED");
    assert.ok(output.every(value => !value.includes("98765.43")));
  }
});


test("general foreign invoice PDF exposes only selling quotation in included-price output", async () => {
  const { Prisma } = await import("@prisma/client");
  const { foreignPricing } = await import("../../../../packages/config/foreign-pricing.cjs");
  for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
    const output: string[] = [];
    const document = { fontSize: () => document, text: (value: string) => { output.push(value); return document; } };
    const pdf = new DocumentPdfService({} as never);
    const renderer = { parseMode: pdf.parseMode.bind(pdf), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string, string][]) => { output.push(...pairs.flat()); }, pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => draw(document) };
    const amount = new Prisma.Decimal("15227.61");
    const pricing = foreignPricing({ buying: { currency: "SAR", amount: "100.25", roe: "75.1234" }, selling: { currency: "USD", amount: "200.10", roe: "76.1" } });
    const db = { serviceInvoice: { findUnique: async () => ({ kind: "GENERAL", foreignPricing: pricing, invoiceNumber: "INV-SYNTHETIC-FX", date: new Date("2035-01-02"), customer: { fullName: "Synthetic customer" }, lines: [{ description: "Synthetic foreign service", qty: 1, unitPrice: amount, amount }], sellingPrice: amount, tax: new Prisma.Decimal(0), discount: new Prisma.Decimal(0), net: amount, paid: new Prisma.Decimal(0) }) } };
    await new PdfController({ ...db, ...unlinkedPackageDb(db) } as never, renderer as never).serviceInvoice("synthetic", mode, {} as never, { user: { isSuperAdmin: true } } as never);
    assert.equal(output.includes("USD 200.10"), mode === "INCLUDED");
    assert.equal(output.includes("76.1"), mode === "INCLUDED");
    assert.equal(output.some(value => value.includes("15227.61")), mode === "INCLUDED");
    for (const secret of ["SAR", "100.25", "75.1234", "7531.12"]) assert.ok(output.every(value => !value.includes(secret)));
  }
});

test("grouped transport PDF scopes trips and hides supplier cost in both modes", async () => {
  const { Prisma } = await import("@prisma/client");
  for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
    const output: string[] = [];
    const document = { fontSize: () => document, text: (value: string) => { output.push(value); return document; } };
    const pdf = new DocumentPdfService({} as never);
    const renderer = { parseMode: pdf.parseMode.bind(pdf), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string, string][]) => { output.push(...pairs.flat()); }, pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => draw(document) };
    const invoice = { id: "group", branchId: "a", invoiceNumber: "TRI-SYNTHETIC", date: new Date("2035-01-01"), notes: "", bookings: [1, 2].map(i => ({ id: "trip" + i, bookingNumber: "TRN-SYNTHETIC-" + i, branchId: "a", customerId: "customer", tripDate: new Date("2035-01-02T23:59:00Z"), pickup: "Airport", dropoff: "Hotel", paxCount: 2, flightItinerary: { version: 1, flights: [{ flightNumber: "SYN42", from: "ISB", to: "JED", departureAt: "2035-01-02T05:00:00Z", arrivalAt: "2035-01-02T09:00:00Z" }] }, vehicleType: "Synthetic vehicle", sellingPrice: new Prisma.Decimal("123.45"), paid: new Prisma.Decimal(0), cost: new Prisma.Decimal("987654.32") })) };
    const db = { transportInvoice: { findUnique: async () => invoice }, customer: { findUnique: async () => ({ branchId: "a", leadId: null }), findMany: async () => [{ id: "customer", fullName: "Synthetic customer" }] } };
    await new PdfController({ ...db, ...unlinkedPackageDb(db) } as never, renderer as never).transportInvoice("group", mode, {} as never, { user: { isSuperAdmin: false, permissions: ["transport.view"], branchIds: ["a"] } } as never);
    assert.ok(output.includes("TRN-SYNTHETIC-1") && output.includes("TRN-SYNTHETIC-2"));
    assert.ok(output.includes("PKR") && output.includes("2035-01-02 23:59"));
    assert.ok(output.includes("Airport -> Hotel"));
    assert.ok(output.includes("SYN42 | ISB -> JED") && output.includes("2035-01-02 05:00:00 UTC"));
    assert.equal(output.some(value => value.includes("123.45")), mode === "INCLUDED");
    assert.equal(output.includes("Invoice total: 246.90"), mode === "INCLUDED");
    assert.ok(output.every(value => !value.includes("987654.32")));
    await assert.rejects(new PdfController({ ...db, ...unlinkedPackageDb(db) } as never, renderer as never).transportInvoice("group", mode, {} as never, { user: { isSuperAdmin: false, permissions: ["transport.view"], branchIds: ["foreign"] } } as never));
  }
});

test("hotel customer PDFs retain stay details in both modes without exposing buying prices", async () => {
  const { Prisma } = await import("@prisma/client");
  for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
    const output: string[] = [], amount = new Prisma.Decimal("123.45");
    const document = { fontSize: () => document, text: (value: string) => { output.push(value); return document; } };
    const pdf = new DocumentPdfService({} as never);
    const renderer = { parseMode: pdf.parseMode.bind(pdf), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string, string][]) => { output.push(...pairs.flat()); }, pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => draw(document) };
    const booking = { id: "synthetic", bookingNumber: "HTL-SYN", customer: { fullName: "Synthetic guest" }, hotel: { name: "Synthetic hotel" }, checkIn: new Date("2044-02-20"), checkOut: new Date("2044-02-22"), sellingPrice: amount, discount: new Prisma.Decimal(0), tax: new Prisma.Decimal(0), net: amount, paid: new Prisma.Decimal(0), balance: amount,
      staySegments: [{ hotel: { name: "Synthetic hotel" }, checkIn: new Date("2044-02-20"), checkOut: new Date("2044-02-22"), mealPlan: "Breakfast", roomView: "City", adultsPerRoom: 1, childrenPerRoom: 1, cancellationDeadline: new Date("2044-02-19T14:30:00.000Z"), rooms: [{ status: "ALLOCATED", pax: [{ passenger: { fullName: "Synthetic room guest A", customerId: "PRIVATE-OWNER-A", passportNumber: "PRIVATE-PASSPORT-A" } }, { passenger: { fullName: "Synthetic room guest B", customerId: "PRIVATE-OWNER-B", passportNumber: "PRIVATE-PASSPORT-B" } }], supplierCost: "987654.32" }] }] };
    await new PdfController({ ...unlinkedPackageDb(), hotelBooking: { findUnique: async () => booking } } as never, renderer as never).hotelReservation("synthetic", mode, {} as never, { user: { isSuperAdmin: true } } as never);
    assert.ok(output.includes("Breakfast") && output.includes("City") && output.includes("1 adults / 1 children"));
    assert.ok(output.includes("2044-02-19T14:30:00.000Z"));
    assert.ok(output.includes("Number to be confirmed | ALLOCATED | Guests: Synthetic room guest A, Synthetic room guest B"));
    for (const secret of ["PRIVATE-OWNER", "PRIVATE-PASSPORT"]) assert.ok(output.every(value => !value.includes(secret)));
    assert.equal(output.some(value => value.includes("123.45")), mode === "INCLUDED");
    assert.ok(output.every(value => !value.includes("987654.32")));
  }
});

test("package PDF prints every component and ticket itinerary, hides buying and rejects inconsistent snapshots before headers", async () => {
  const { Prisma } = await import("@prisma/client");
  const { packageVoucherInput } = await import("../umrah/package-voucher-input");
  const parsed = packageVoucherInput({ date: "2035-01-02", customerId: "customer", components: ["VISA", "TICKET", "HOTEL", "TRANSPORT"].map(kind => ({ kind, description: `Synthetic ${kind} component`, qty: 2, buying: "11111.11", selling: "123.45", foreignPricing: { buying: { currency: "SAR", amount: "11111.11", roe: "1" }, selling: { currency: "USD", amount: "123.45", roe: "1" } }, supplierId: "PRIVATE-SUPPLIER", ...(kind === "TICKET" ? { flights: [{ flightNumber: "SYN42", from: "ISB", to: "JED", departureAt: "2035-01-02T05:00Z", arrivalAt: "2035-01-02T09:00Z" }] } : {}) })) });
  for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
    const output: string[] = [];
    const document = { fontSize: () => document, text: (value: string) => { output.push(value); return document; } };
    const pdf = new DocumentPdfService({} as never);
    let draws = 0;
    const renderer = { parseMode: pdf.parseMode.bind(pdf), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string, string][]) => { output.push(...pairs.flat()); }, pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => { draws++; return draw(document); } };
    const booking = { id: "package", bookingNumber: "UMR-SYN", customer: { fullName: "Synthetic guest" }, createdAt: new Date("2034-01-01"), passengers: [], net: parsed.net, sellingPrice: parsed.net, discount: new Prisma.Decimal(0), tax: new Prisma.Decimal(0), paid: new Prisma.Decimal(0), balance: parsed.net, packageComponents: { version: 1, date: parsed.date, components: parsed.components } };
    const controller = new PdfController({ umrahBooking: { findUnique: async () => booking } } as never, renderer as never);
    await controller.umrahBooking("package", mode, {} as never, { user: { isSuperAdmin: true } } as never);
    for (const kind of ["VISA", "TICKET", "HOTEL", "TRANSPORT"]) assert.ok(output.includes(`Synthetic ${kind} component`));
    assert.ok(output.includes("2035-01-02") && output.includes("PKR") && output.includes("SYN42 | ISB -> JED"));
    assert.equal(output.some(value => value.includes("123.45")), mode === "INCLUDED");
    assert.ok(output.every(value => !/11111\.11|PRIVATE-SUPPLIER|SAR/.test(value)));
    assert.equal(output.some(value => value.includes("Unit quotation USD")), mode === "INCLUDED");
    booking.packageComponents.components[0].foreignPricing!.buying.roe = "7";
    await assert.rejects(controller.umrahBooking("package", mode, {} as never, { user: { isSuperAdmin: true } } as never), /Stored package components need review/);
    booking.packageComponents.components[0].foreignPricing!.buying.roe = "1";
    booking.net = new Prisma.Decimal("999.99");
    await assert.rejects(controller.umrahBooking("package", mode, {} as never, { user: { isSuperAdmin: true } } as never), /Package totals need review/);
    assert.equal(draws, 1);
  }
});

test("receipt batch PDF prints reconciled allocations and requires global finance authority before reading", async () => {
  const { Prisma } = await import("@prisma/client");
  const { createHash } = await import("node:crypto");
  const { receiptBatchInput } = await import("../finance/receipt-operations");
  for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
    const output: string[] = [], document = { fontSize: () => document, text: (value: string) => { output.push(value); return document; } };
    const pdf = new DocumentPdfService({} as never); let draws = 0, reads = 0;
    const renderer = { parseMode: pdf.parseMode.bind(pdf), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string, string][]) => output.push(...pairs.flat()), pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => { draws++; return draw(document); } };
    const reference = "rb_" + "a".repeat(64), receipt = { id: "r", receiptNo: "REC-SYN", amount: new Prisma.Decimal("0.30"), customerId: "customer", branchId: "branch", serviceInvoiceId: "invoice", bookingId: null, ticketSaleId: null, hotelBookingId: null, transportBookingId: null, starBookingId: null, serviceInvoice: { invoiceNumber: "INV-SYN" } };
    const fingerprint = createHash("sha256").update(JSON.stringify(receiptBatchInput({ customerId: "customer", branchId: "branch", amount: "0.30", method: "CASH", allocations: [{ source: "serviceInvoiceId", sourceId: "invoice", amount: "0.30" }] }))).digest("hex");
    const batch = { id: reference, batchNumber: "RB-SYN", customerId: "customer", branchId: "branch", amount: new Prisma.Decimal("0.30"), method: "CASH", createdAt: new Date("2035-01-02"), customer: { fullName: "Synthetic customer" }, branch: { name: "Synthetic branch" }, notes: "", receipts: [receipt], fingerprint, createdById: "actor" };
    const db = { receiptBatch: { findUnique: async () => { reads++; return batch; } }, auditLog: { findUnique: async () => ({ action: "CREATE_RECEIPT_BATCH", entity: "ReceiptBatch", userId: "actor", after: { fingerprint } }), findFirst: async () => null }, $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback(db) };
    const controller = new PdfController({ ...db, ...unlinkedPackageDb(db) } as never, renderer as never);
    await assert.rejects(controller.receiptBatch(reference, mode, {} as never, { user: { isSuperAdmin: false, permissions: ["account.view", "document.view"] } } as never), { status: 403 });
    assert.equal(reads, 0);
    await controller.receiptBatch(reference, mode, {} as never, { user: { isSuperAdmin: true } } as never);
    assert.ok(output.includes("REC-SYN") && output.includes("INV-SYN"));
    assert.equal(output.some(value => value.includes("0.30")), mode === "INCLUDED");
    batch.amount = new Prisma.Decimal("0.31");
    await assert.rejects(controller.receiptBatch(reference, mode, {} as never, { user: { isSuperAdmin: true } } as never), { status: 409 });
    assert.equal(draws, 1);
  }
});

test("seat record PDF labels manual allocation and enforces view and branch scope before output", async () => {
  const row = { id: "seat", bookingNumber: "GB-SYN", branchId: "a", seats: 2, status: "RELEASED", createdAt: new Date("2035-01-01"), updatedAt: new Date("2035-01-02"), customer: { fullName: "Synthetic customer" }, group: { groupNumber: "GROUP-SYN", sector: "ISB-JED", departureDate: null }, notes: "Synthetic note", flightItinerary: { version: 1, flights: [{ flightNumber: "SYN-RECORDED", from: "ISB", to: "JED", departureAt: "2035-01-02T05:00Z", arrivalAt: "2035-01-02T09:00Z" }] } };
  const user = { isSuperAdmin: false, permissions: ["ticket.view"], branchIds: ["a"] } as AuthUser;
  const output: string[] = [];
  const doc = { fontSize: () => doc, text: (text: string) => { output.push(text); return doc; } };
  let reads = 0, writes = 0;
  const db = { ticketSeatBooking: { findFirst: async ({ where }: { where: { branchId?: { in: string[] } } }) => { reads++; return where.branchId?.in.includes("a") ? row : null; } } };
  const renderer = { pipeA4: (_res: unknown, _name: string, mode: string, draw: (doc: unknown) => void) => { writes++; assert.equal(mode, "EXCLUDED"); draw(doc); }, writeKV: (_doc: unknown, pairs: string[][]) => output.push(...pairs.flat()) };
  const controller = new PdfController({ ...db, ...unlinkedPackageDb(db) } as never, renderer as never);
  await controller.ticketSeatBooking("seat", {} as never, { user } as never);
  assert.ok(output.includes("Group Seat Record GB-SYN - RELEASED"));
  assert.ok(output.some(text => text.includes("not an issued ticket")));
  assert.ok(output.some(text => text.includes("retained for history only")));
  assert.ok(output.includes("Not recorded") && output.includes("2"));
  assert.ok(output.includes("SYN-RECORDED | ISB -> JED"));
  await assert.rejects(controller.ticketSeatBooking("seat", {} as never, { user: { ...user, branchIds: ["foreign"] } } as never), { status: 404 });
  const before = reads;
  await assert.rejects(controller.ticketSeatBooking("seat", {} as never, { user: { ...user, permissions: [] } } as never), { status: 403 });
  assert.equal(reads, before); assert.equal(writes, 1);
  row.flightItinerary.flights[0].arrivalAt = "2035-01-01T09:00Z";
  await assert.rejects(controller.ticketSeatBooking("seat", {} as never, { user } as never), { status: 400 });
  assert.equal(writes, 1);
});

test("individual transport customer PDF prints selling total instead of supplier margin", async () => {
  const { Prisma } = await import("@prisma/client");
  for (const mode of ["INCLUDED", "EXCLUDED"] as const) {
    const output: string[] = [], document = { fontSize: () => document, text: (value: string) => { output.push(value); return document; } };
    const pdf = new DocumentPdfService({} as never);
    const renderer = { parseMode: pdf.parseMode.bind(pdf), customerLines: pdf.customerLines.bind(pdf), writeKV: (_doc: unknown, pairs: [string, string][]) => output.push(...pairs.flat()), pipeA4: (_res: unknown, _name: string, _mode: string, draw: (doc: unknown) => void) => draw(document) };
    const booking = { id: "t", bookingNumber: "TRN-SYN", customer: { fullName: "Synthetic customer" }, pickup: "Airport", dropoff: "Hotel", tripDate: new Date("2035-01-02"), paxCount: 1, status: "Reserved", sellingPrice: new Prisma.Decimal("123.45"), net: new Prisma.Decimal("9.99"), paid: new Prisma.Decimal(0) };
    await new PdfController({ ...unlinkedPackageDb(), transportBooking: { findUnique: async () => booking } } as never, renderer as never).transportBooking("t", mode, {} as never, { user: { isSuperAdmin: true } } as never);
    assert.equal(output.includes("Total: 123.45"), mode === "INCLUDED"); assert.ok(output.every(value => !value.includes("9.99")));
  }
});

function pdfText(bytes:Buffer){let decoded="";for(const match of bytes.toString("latin1").matchAll(/<<(?:(?!>>)[\s\S])*?\/Length\s+(\d+)(?:(?!>>)[\s\S])*?>>\s*stream\r?\n/g)){try{const operators=inflateSync(bytes.subarray(match.index!+match[0].length,match.index!+match[0].length+Number(match[1]))).toString("latin1");decoded+=Array.from(operators.matchAll(/<([0-9a-f]+)>/gi),m=>Buffer.from(m[1],"hex").toString("latin1")).join("");}catch{}}return decoded;}
test("published private document presets render in actual PDFs while keeping report and price boundaries",async()=>{
 const layout={...defaultDocumentLayout,palette:"ocean" as const,tagline:"SYNTHETIC DOCUMENT TAGLINE",agencySignature:"SYNTHETIC AGENCY REVIEW",customerSignature:"SYNTHETIC CUSTOMER ACK"};
 for(const state of ["DRAFT","PUBLISHED"])for(const internalReport of [false,true]){
  const stream=new PassThrough(),chunks:Buffer[]=[];stream.on("data",chunk=>chunks.push(chunk));const headers:Record<string,unknown>={};const res=Object.assign(stream,{setHeader:(key:string,value:unknown)=>{headers[key]=value;}});
  const service=new DocumentPdfService({companySettings:{findFirst:async()=>null},cmsPage:{findUnique:async()=>({status:state,published:{documentLayout:layout}})}} as never);
  await service.pipeA4(res as never,"synthetic-layout","EXCLUDED",doc=>doc.text("SYNTHETIC BODY"),{internalReport,includeCompanyTerms:false});await finished(stream);
  const bytes=Buffer.concat(chunks),text=pdfText(bytes);assert.match(bytes.toString("latin1"),/^%PDF/);assert.ok(text.includes("SYNTHETIC BODY"));assert.equal(text.includes(layout.tagline),state==="PUBLISHED");assert.equal(text.includes(layout.agencySignature),state==="PUBLISHED"&&!internalReport);assert.equal(text.includes(layout.customerSignature),state==="PUBLISHED"&&!internalReport);assert.ok(text.includes(internalReport?"INTERNAL ACCOUNTING REPORT":"PRICE EXCLUDED"));assert.equal(headers["Cache-Control"],"private, no-store");
 }
 const service=new DocumentPdfService({companySettings:{findFirst:async()=>null},cmsPage:{findUnique:async()=>({status:"PUBLISHED",published:{documentLayout:{...layout,palette:"red"}}})}} as never);
 await assert.rejects(service.pipeA4({setHeader:()=>assert.fail("Headers sent for invalid configuration")} as never,"bad-layout","INCLUDED",()=>assert.fail("Drawn invalid configuration")));
});

test("all quotation block orders render recorded values once and preserve selling-price exclusion in actual PDFs",async()=>{
 const orders=(values:string[]):string[][]=>values.length?values.flatMap((value,index)=>orders(values.filter((_,i)=>i!==index)).map(rest=>[value,...rest])):[[]];
 const data={number:"ORDER-QUOTE",date:"2035-01-02",currency:"USD",customer:"ORDER CUSTOMER",items:[{description:"ORDER ITEM A",quantity:"2",selling:"50.00"},{description:"ORDER ITEM B",quantity:"1",selling:"23.45"}],totals:[{label:"Subtotal",value:"123.45"},{label:"Discount",value:"0.00"},{label:"Tax",value:"0.00"},{label:"Net",value:"123.45"},{label:"Supplier cost",value:"98765.43"}],terms:"ORDER QUOTATION TERMS 4321.09"};
 for(const order of orders(["details","items","totals","terms"]))for(const mode of ["INCLUDED","EXCLUDED"] as const){
  const layout={...defaultDocumentLayout,quotation:{order:order as ("details"|"items"|"totals"|"terms")[],subheading:"SYNTHETIC PROPOSAL"}};
  const pdf=new DocumentPdfService({companySettings:{findFirst:async()=>({companyName:"Synthetic company",terms:"ORDER COMPANY TERMS"})},cmsPage:{findUnique:async()=>({status:"PUBLISHED",published:{documentLayout:layout}})}} as never);
  const stream=new PassThrough(),chunks:Buffer[]=[];stream.on("data",chunk=>chunks.push(chunk));const response=Object.assign(stream,{setHeader:()=>{}});
  await pdf.pipeA4(response as never,"order-test",mode,(doc,brand,selected)=>drawQuotation(doc,pdf,data,mode,brand,selected),{template:"quotation"});await finished(stream);
  const text=pdfText(Buffer.concat(chunks));assert.ok(text.includes("Quotation ORDER-QUOTE"));assert.ok(text.includes("SYNTHETIC PROPOSAL"));assert.equal(text.split("ORDER ITEM A").length-1,1);assert.equal(text.split("ORDER ITEM B").length-1,1);assert.equal(text.split("ORDER QUOTATION TERMS").length-1,mode==="INCLUDED"?1:0);assert.equal(text.includes("4321.09"),mode==="INCLUDED");assert.equal(text.split("ORDER COMPANY TERMS").length-1,1);assert.ok(!text.includes("98765.43"));
  const markers:Record<string,string>={details:"ORDER CUSTOMER",items:"ORDER ITEM A",totals:"Net: 123.45",terms:"ORDER COMPANY TERMS"};const visible=order.filter(block=>mode!=="EXCLUDED"||block!=="totals");let previous=-1;for(const block of visible){const current=text.indexOf(markers[block]);assert.ok(current>previous,order.join(",")+" "+mode+" "+block);previous=current;}
  for(const amount of ["123.45","50.00","23.45"])assert.equal(text.includes(amount),mode==="INCLUDED");
 }
});

test("repeating quotation rows paginate without losing rows, terms or a single recorded net",async()=>{
 const layout={...defaultDocumentLayout,quotation:{order:["terms","details","items","totals"] as ("details"|"items"|"totals"|"terms")[],subheading:"LONG QUOTATION"}};
 const data={number:"LONG-QUOTE",date:"2035-01-02",currency:"PKR",customer:"Synthetic long quotation",items:Array.from({length:100},(_,index)=>({description:"LONG ITEM "+index,quantity:"1",selling:"1.00"})),totals:[{label:"Net",value:"100.00"}],terms:"LONG QUOTATION TERMS"};
 const pdf=new DocumentPdfService({companySettings:{findFirst:async()=>({companyName:"Synthetic company",terms:"LONG COMPANY TERMS"})},cmsPage:{findUnique:async()=>({status:"PUBLISHED",published:{documentLayout:layout}})}} as never);
 const stream=new PassThrough(),chunks:Buffer[]=[];stream.on("data",chunk=>chunks.push(chunk));const response=Object.assign(stream,{setHeader:()=>{}});
 await pdf.pipeA4(response as never,"long-quote","INCLUDED",(doc,brand,selected)=>drawQuotation(doc,pdf,data,"INCLUDED",brand,selected),{template:"quotation"});await finished(stream);
 const bytes=Buffer.concat(chunks),text=pdfText(bytes);assert.ok((bytes.toString("latin1").match(/\/Type\s*\/Page\b/g)??[]).length>1);assert.equal((text.match(/LONG ITEM [0-9]+/g)??[]).length,100);assert.ok(text.includes("LONG ITEM 99"));for(const marker of ["LONG QUOTATION TERMS","LONG COMPANY TERMS","Net: 100.00"])assert.equal(text.split(marker).length-1,1);
});

test("invoice and receipt mandatory section permutations preserve actual PDF data and price exclusion",async()=>{
 const permutations=(items:string[]):string[][]=>items.length?items.flatMap((item,index)=>permutations(items.filter((_,i)=>i!==index)).map(rest=>[item,...rest])):[[]];
 for(const family of Object.keys(protectedDocumentFamilies) as ProtectedDocumentFamily[]){
 for(const order of permutations(protectedDocumentFamilies[family]))for(const mode of ["INCLUDED","EXCLUDED"] as const){
 const layout={...defaultDocumentLayout,[family]:{order,subheading:"SYNTHETIC FAMILY GUIDE"}};
 const pdf=new DocumentPdfService({companySettings:{findFirst:async()=>({terms:"SYNTHETIC COMPANY INSTRUCTIONS"})}} as never);
 const stream=new PassThrough(),chunks:Buffer[]=[];stream.on("data",chunk=>chunks.push(chunk));
 await pdf.pipeA4(Object.assign(stream,{setHeader:()=>{}}) as never,"synthetic-"+family,mode,(doc,brand,preset)=>{doc.text("Immutable document reference");drawProtectedBody(doc,preset,family,{details:()=>pdf.writeKV(doc,[["Customer","SYNTHETIC CUSTOMER"],["Currency","PKR"]]),items:()=>doc.text("SYNTHETIC RECORDED ITEM"),totals:()=>pdf.customerLines(mode,[{label:"Recorded total",value:"123.45"},{label:"Supplier cost",value:"98765.43"}]).forEach(line=>doc.text(line.label+": "+line.value))},brand);},{template:family,layoutOverride:layout as never});
 await finished(stream);const text=pdfText(Buffer.concat(chunks));
 assert.ok(text.includes("SYNTHETIC CUSTOMER"));assert.ok(text.includes("SYNTHETIC FAMILY GUIDE"));assert.equal(text.split("SYNTHETIC COMPANY INSTRUCTIONS").length-1,protectedDocumentFamilies[family].includes("terms")?1:0);
 assert.equal(text.includes("123.45"),mode==="INCLUDED"&&protectedDocumentFamilies[family].includes("totals"));assert.ok(!text.includes("98765.43"));
 const markers={details:"SYNTHETIC CUSTOMER",items:"SYNTHETIC RECORDED ITEM",totals:"Recorded total",terms:"SYNTHETIC COMPANY INSTRUCTIONS"};const visible=order.filter(block=>block!=="totals"||mode==="INCLUDED");
 for(let i=1;i<visible.length;i++)assert.ok(text.indexOf(markers[visible[i-1] as keyof typeof markers])<text.indexOf(markers[visible[i] as keyof typeof markers]));
 }}
});

test("quotation paper formats paginate actual PDFs without changing other families or price privacy",async()=>{
 const dimensions={A4:[595.28,841.89],A5:[419.53,595.28],LETTER:[612,792]};
 for(const size of ["A4","A5","LETTER"] as const)for(const orientation of ["portrait","landscape"] as const)for(const mode of ["INCLUDED","EXCLUDED"] as const){
  const layout={...defaultDocumentLayout,quotationPage:{size,orientation}},data={number:"FORMAT-QUOTE",date:"2035-01-02",currency:"PKR",customer:"SYNTHETIC PAPER CUSTOMER",items:Array.from({length:100},(_,i)=>({description:"FORMAT ROW "+String(i).padStart(3,"0"),quantity:"1",selling:"123.45"})),totals:[{label:"Net",value:"12345.00"},{label:"Supplier cost",value:"98765.43"}]},pdf=new DocumentPdfService({companySettings:{findFirst:async()=>({companyName:"Synthetic paper company"})},cmsPage:{findUnique:async()=>({status:"PUBLISHED",published:{documentLayout:layout}})}} as never),stream=new PassThrough(),chunks:Buffer[]=[];stream.on("data",chunk=>chunks.push(chunk));
  await pdf.pipeA4(Object.assign(stream,{setHeader:()=>{}}) as never,"synthetic-paper",mode,(doc,brand,preset)=>{assert.ok(Math.abs(doc.page.width-(orientation==="landscape"?dimensions[size][1]:dimensions[size][0]))<0.02);drawQuotation(doc,pdf,data,mode,brand,preset);},{template:"quotation"});await finished(stream);const bytes=Buffer.concat(chunks),text=pdfText(bytes),boxes=[...bytes.toString("latin1").matchAll(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/g)];assert.ok(boxes.length>1);for(const box of boxes){const [width,height]=orientation==="landscape"?[dimensions[size][1],dimensions[size][0]]:dimensions[size];assert.ok(Math.abs(Number(box[1])-width)<0.02);assert.ok(Math.abs(Number(box[2])-height)<0.02);}for(let i=0;i<100;i++)assert.equal(text.split("FORMAT ROW "+String(i).padStart(3,"0")).length-1,1);assert.equal(text.includes("12345.00"),mode==="INCLUDED");assert.equal(text.includes("98765.43"),false);assert.ok(text.includes("Authorized agency signatory"));assert.ok(text.includes("Customer / traveller acknowledgement"));
 }
 const stream=new PassThrough(),chunks:Buffer[]=[];stream.on("data",chunk=>chunks.push(chunk));const pdf=new DocumentPdfService({companySettings:{findFirst:async()=>null},cmsPage:{findUnique:async()=>({status:"PUBLISHED",published:{documentLayout:{...defaultDocumentLayout,quotationPage:{size:"A5",orientation:"landscape"}}}})}} as never);await pdf.pipeA4(Object.assign(stream,{setHeader:()=>{}}) as never,"unchanged-receipt","EXCLUDED",doc=>{assert.ok(Math.abs(doc.page.width-595.28)<0.02);doc.text("Unchanged receipt body");},{template:"receipt"});await finished(stream);assert.match(Buffer.concat(chunks).toString("latin1"),/\/MediaBox\s*\[0 0 595.28 841.89\]/);
});

test("all protected document families paginate every configured paper format and preserve financial controls",async()=>{
 const dimensions={A4:[595.28,841.89],A5:[419.53,595.28],LETTER:[612,792]};for(const family of Object.keys(protectedDocumentFamilies) as ProtectedDocumentFamily[])for(const size of ["A4","A5","LETTER"] as const)for(const orientation of ["portrait","landscape"] as const)for(const mode of ["INCLUDED","EXCLUDED"] as const){const layout={...defaultDocumentLayout,documentPages:{[family]:{size,orientation}},[family]:{order:protectedDocumentFamilies[family],subheading:"Protected paper guide"}},pdf=new DocumentPdfService({companySettings:{findFirst:async()=>null}} as never),stream=new PassThrough(),chunks:Buffer[]=[];stream.on("data",chunk=>chunks.push(chunk));await pdf.pipeA4(Object.assign(stream,{setHeader:()=>{}}) as never,"family-paper",mode,(doc,brand,selected)=>drawProtectedBody(doc,selected,family,{details:()=>pdf.writeKV(doc,Array.from({length:36},(_,i)=>["PAPER ROW "+String(i).padStart(3,"0"),"Synthetic recorded detail"] as [string,string])),items:()=>doc.text("Recorded item"),totals:()=>pdf.customerLines(mode,[{label:"Recorded total",value:"123.45"},{label:"Supplier cost",value:"98765.43"}]).forEach(line=>doc.text(line.label+": "+line.value))},brand),{template:family,layoutOverride:layout,internalReport:family==="supplierForeignPartial"});await finished(stream);const bytes=Buffer.concat(chunks),text=pdfText(bytes),boxes=[...bytes.toString("latin1").matchAll(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/g)];assert.ok(boxes.length>1,family+" must paginate");const [width,height]=orientation==="landscape"?[dimensions[size][1],dimensions[size][0]]:dimensions[size];for(const box of boxes){assert.ok(Math.abs(Number(box[1])-width)<0.02);assert.ok(Math.abs(Number(box[2])-height)<0.02);}for(let i=0;i<36;i++)assert.equal(text.split("PAPER ROW "+String(i).padStart(3,"0")).length-1,1);assert.equal(text.includes("123.45"),mode==="INCLUDED"&&protectedDocumentFamilies[family].includes("totals"));assert.equal(text.includes("98765.43"),false);assert.equal(text.includes("Authorized agency signatory"),family!=="supplierForeignPartial");if(family==="supplierForeignPartial")assert.ok(text.includes("INTERNAL ACCOUNTING REPORT"));}
});
