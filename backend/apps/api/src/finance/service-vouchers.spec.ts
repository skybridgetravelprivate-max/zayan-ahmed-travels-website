import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { serviceVoucherInput } from "./service-vouchers";
import { invoiceContextInput, readInvoiceContext, writeInvoiceContext } from "./invoice-context";
import type { AuthUser } from "../auth/auth.types";
import type { PrismaService } from "../common/prisma.service";
import { receiptBatchInput } from "./receipt-operations";

test("batch receipt allocation is explicit, exact, unique and bounded without automatic distribution", () => {
  const first = { source: "ticketSaleId", sourceId: "ticket", amount: "0.10" }, second = { source: "serviceInvoiceId", sourceId: "invoice", amount: "0.20" };
  const body = { customerId: "customer", branchId: "branch", amount: "0.30", method: "CASH", allocations: [first, second] };
  assert.equal(receiptBatchInput(body).amount, "0.30");
  assert.deepEqual(receiptBatchInput(body), receiptBatchInput({ ...body, allocations: [second, first] }));
  for (const raw of [null, { ...body, amount: "0.31" }, { ...body, method: "CARD" }, { ...body, branchId: undefined }, { ...body, notes: "bad\u0000text" }, { ...body, allocations: [] }, { ...body, allocations: [first, first] }, { ...body, allocations: [{ ...first, amount: "0" }] }, { ...body, allocations: [{ ...first, source: "unknown" }] }, { ...body, allocations: [{ ...first, amount: "0.001" }] }, { ...body, allocations: Array(26).fill(first) }, { ...body, automaticAllocation: true }]) assert.throws(() => receiptBatchInput(raw));
});

test("commercial references reject forged fields and preserve legacy missing context", () => {
  assert.equal(invoiceContextInput(undefined), undefined);
  assert.equal(invoiceContextInput({}), undefined);
  assert.deepEqual(invoiceContextInput({ manualVoucherNo: " Manual-1 ", consultantId: "con_1", shirkaId: "sh-1" }), { manualVoucherNo: "Manual-1", consultantId: "con_1", shirkaId: "sh-1" });
  for (const raw of [null, [], { commission: "10" }, { manualVoucherNo: "bad\nvalue" }, { consultantId: "bad/id" }, { shirkaId: 2 }, { manualVoucherNo: "x".repeat(101) }]) assert.throws(() => invoiceContextInput(raw));
});

const contextUser: AuthUser = { id: "actor", email: "test@example.invalid", username: "test", fullName: "Synthetic", permissions: ["ticket.view"], roleNames: [], branchIds: ["branch"], defaultBranchId: "branch", isSuperAdmin: false };
function contextFixture() {
  const context = { branchId: "branch", createdById: "actor", manualVoucherNo: "Manual-1", consultantName: "Saved consultant", shirkaName: "Saved Shirka", consultantId: "private", createdAt: new Date() };
  const parent = { branchId: "branch", tickets: [{ branchId: "branch", customerId: "customer", passengerId: null }] };
  const customer = { branchId: "branch", leadId: null };
  const db = { invoiceContext: { findUnique: async () => context }, entryVoucher: { findUnique: async () => parent }, customer: { findUnique: async () => customer } };
  return { db: db as unknown as PrismaService, context, parent, customer };
}
test("commercial context reads expose only public references and enforce parent/people branch scope", async () => {
  const fixture = contextFixture();
  assert.deepEqual(await readInvoiceContext(fixture.db, contextUser, "TICKET", "voucher"), { manualVoucherNo: "Manual-1", consultantName: "Saved consultant", shirkaName: "Saved Shirka" });
  fixture.customer.branchId = "other";
  await assert.rejects(readInvoiceContext(fixture.db, contextUser, "TICKET", "voucher"));
  fixture.customer.branchId = "branch"; fixture.parent.branchId = "other";
  await assert.rejects(readInvoiceContext(fixture.db, contextUser, "TICKET", "voucher"));
});
test("commercial context blocks unrelated actors, service invoices and malformed child groups", async () => {
  const fixture = contextFixture();
  await assert.rejects(readInvoiceContext(fixture.db, { ...contextUser, id: "other", permissions: ["ticket.create"] }, "TICKET", "voucher"));
  await assert.rejects(readInvoiceContext(fixture.db, contextUser, "GENERAL", "invoice"));
  await assert.rejects(readInvoiceContext(fixture.db, contextUser, "__proto__", "invoice"));
  fixture.parent.tickets = [];
  await assert.rejects(readInvoiceContext(fixture.db, contextUser, "TICKET", "voucher"));
  fixture.parent.tickets = Array(26).fill({ branchId: "branch", customerId: "customer", passengerId: null });
  await assert.rejects(readInvoiceContext(fixture.db, contextUser, "TICKET", "voucher"));
});
test("legacy posting without commercial context performs no database operation", async () => {
  await writeInvoiceContext({} as Parameters<typeof writeInvoiceContext>[0], contextUser, "TICKET", "voucher", "branch");
});

const valid = { date: "2035-01-02", customerId: "customer", supplierId: "supplier", tax: "0.20", discount: "0.20", lines: [{ description: "Synthetic service", qty: 3, unitPrice: "0.20", cost: "0.10" }] };

test("visa line links require explicit valid passengers, reject duplicates and preserve legacy hash inputs", () => {
  const line = { description: "Visa processing", qty: 1, unitPrice: "1", cost: "0", visaDetails: { fullName: "Synthetic", passportNo: "SYN", country: "Synthetic country" } };
  const body = { ...valid, tax: "0", discount: "0", lines: [line] };
  assert.equal(serviceVoucherInput(body, "VISA").visaLinks, undefined);
  assert.deepEqual(serviceVoucherInput({ ...body, lines: [{ ...line, passengerId: "person", visaApplicationId: "application" }] }, "VISA").visaLinks, [{ passengerId: "person", visaApplicationId: "application" }]);
  for (const lines of [[{ ...line, visaApplicationId: "application" }], [{ ...line, passengerId: "bad/id" }], [{ ...line, passengerId: "person" }, { ...line, passengerId: "person" }], [{ ...line, passengerId: "person", visaDetails: { ...line.visaDetails, applicationNo: "forged" } }]]) assert.throws(() => serviceVoucherInput({ ...body, lines }, "VISA"));
  assert.throws(() => serviceVoucherInput({ ...valid, lines: [{ ...valid.lines[0], passengerId: "person" }] }));
});
test("service voucher uses exact quantity rates and independent supplier costs", () => {
  const input = serviceVoucherInput(valid);
  assert.equal(input.net.toFixed(2), "0.60");
  assert.equal(input.cost.toFixed(2), "0.30");
  assert.equal(input.lines[0].cost.div(input.lines[0].qty).toFixed(2), "0.10");
});

test("visa passengers keep independent quoted prices without aggregate conversion or losing native lines", () => {
  const quote = { buying: { currency: "SAR", amount: "0.01", roe: "1.5" }, selling: { currency: "USD", amount: "0.01", roe: "2.5" } };
  const quoted = { description: "Visa processing", qty: 1, cost: "0.02", unitPrice: "0.03", foreignPricing: quote, visaDetails: { fullName: "Synthetic", passportNo: "SYN-A", country: "Synthetic" } };
  const native = { description: "Native visa processing", qty: 1, cost: "0.10", unitPrice: "0.20", visaDetails: { fullName: "Synthetic native", passportNo: "SYN-C", country: "Synthetic" } };
  const body = { date: valid.date, customerId: valid.customerId, supplierId: valid.supplierId, lines: [quoted, { ...quoted, visaDetails: { ...quoted.visaDetails, passportNo: "SYN-B" } }, native] };
  const result = serviceVoucherInput(body, "VISA");
  assert.equal(result.lines.length, 3); assert.equal(result.cost.toFixed(2), "0.14"); assert.equal(result.net.toFixed(2), "0.26");
  assert.equal(result.lineQuotes?.filter(Boolean).length, 2); assert.equal(result.lineQuotes?.[2], null);
  assert.equal(result.foreignPricing, undefined);
  assert.equal(serviceVoucherInput({ ...body, lines: [native] }, "VISA").lineQuotes, undefined);
  for (const change of [{ cost: "0.03" }, { unitPrice: "0.04" }, { foreignPricing: null }, { qty: 2 }, { foreignPricing: { ...quote, selling: { ...quote.selling, baseAmount: "0.03" } } }]) assert.throws(() => serviceVoucherInput({ ...body, lines: [{ ...quoted, ...change }] }, "VISA"));
  assert.throws(() => serviceVoucherInput(body, "GENERAL"));
});

test("general foreign quotation independently derives buying and selling PKR and rejects tampering", () => {
  const foreignPricing = { buying: { currency: "SAR", amount: "100.25", roe: "75.1234" }, selling: { currency: "USD", amount: "200.1", roe: "76.1" } };
  const body = { ...valid, tax: "0", discount: "0", foreignPricing, lines: [{ description: "Synthetic foreign general invoice", qty: 1, unitPrice: "15227.61", cost: "7531.12" }] };
  const input = serviceVoucherInput(body);
  assert.equal(input.foreignPricing?.buying.baseAmount, "7531.12");
  assert.equal(input.net.toFixed(2), "15227.61");
  assert.equal(serviceVoucherInput(valid).foreignPricing, undefined);
  for (const bad of [{ ...body, tax: "0.01" }, { ...body, discount: "0.01" }, { ...body, lines: [{ ...body.lines[0], qty: 2 }] }, { ...body, lines: [body.lines[0], body.lines[0]] }, { ...body, lines: [{ ...body.lines[0], cost: "0" }] }, { ...body, lines: [{ ...body.lines[0], unitPrice: "1" }] }, { ...body, foreignPricing: null }]) assert.throws(() => serviceVoucherInput(bad));
  assert.throws(() => serviceVoucherInput(body, "VISA"));
});
test("service voucher rejects missing billing/supplier accounts, invalid dates and quantities", () => {
  for (const body of [{ ...valid, supplierId: undefined }, { ...valid, customerId: undefined }, { ...valid, date: "2035-02-30" }, { ...valid, lines: [] }, { ...valid, lines: [{ ...valid.lines[0], qty: 1.5 }] }, { ...valid, lines: [{ description: "Missing buying", unitPrice: "1" }] }, { ...valid, discount: "99" }, { ...valid, paid: "0.60" }]) assert.throws(() => serviceVoucherInput(body));
});

test("visa invoices require one identified passenger per line and preserve exact final rates", () => {
  const line = { description: "Visa processing", qty: 1, unitPrice: "0.31", cost: "0.12", visaDetails: { fullName: " Passenger One ", passportNo: "TEST123", country: "Saudi Arabia", travelDate: "2035-01-05", exitDate: "2035-01-20" } };
  const body = { date: valid.date, customerId: valid.customerId, supplierId: valid.supplierId, lines: [line, { ...line, visaDetails: { ...line.visaDetails, fullName: "Passenger Two", passportNo: "TEST456" } }] };
  const input = serviceVoucherInput(body, "VISA");
  assert.equal(input.net.toFixed(2), "0.62"); assert.equal(input.cost.toFixed(2), "0.24");
  assert.equal(input.visaDetails?.[0].fullName, "Passenger One");
  assert.throws(() => serviceVoucherInput(body));
  for (const changed of [{ ...line, qty: 2 }, { ...line, serviceId: "service" }, { ...line, visaDetails: { ...line.visaDetails, passportNo: "" } }, { ...line, visaDetails: { ...line.visaDetails, status: "APPROVED" } }, { ...line, visaDetails: { ...line.visaDetails, exitDate: "2035-01-01" } }, { ...line, visaDetails: { ...line.visaDetails, travelDate: "2035-02-30" } }]) assert.throws(() => serviceVoucherInput({ ...body, lines: [changed] }, "VISA"));
  assert.throws(() => serviceVoucherInput({ ...body, tax: "1" }, "VISA"));
  assert.throws(() => serviceVoucherInput({ ...body, lines: Array(51).fill(line) }, "VISA"));
});
