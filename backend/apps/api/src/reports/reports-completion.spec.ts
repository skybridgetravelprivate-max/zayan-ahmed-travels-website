import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough } from "node:stream";
import { finished } from "node:stream/promises";
import { printCustomerInvoices } from "./customer-invoices-pdf";
import { DocumentPdfService } from "../documents/document-pdf.service";

test("combined invoice PDF includes every page of invoices, exact totals and private headers without supplier fields", async () => {
  const captured: string[][] = [];
  class TracedPdf extends DocumentPdfService {
    override writeKV(doc: PDFKit.PDFDocument, rows: [string, string][]) { captured.push(...rows); super.writeKV(doc, rows); }
  }
  const pdf = new TracedPdf({ companySettings: { findFirst: async () => null } } as never);
  const stream = new PassThrough(), chunks: Buffer[] = [], headers: Record<string, unknown> = {};
  stream.on("data", chunk => chunks.push(chunk));
  const response = Object.assign(stream, { setHeader: (name: string, value: unknown) => { headers[name] = value; } });
  const rows = Array.from({ length: 105 }, (_, i) => ({ customer: "Synthetic customer", customerNumber: "SYN-CUSTOMER", currency: "PKR", invoice: `SYN-INVOICE-${i}`, service: "Ticket", saleDate: "2094-01-01", debit: "0.30", credit: "0.10", balance: "0.20", supplierCost: "777.77" }));
  await printCustomerInvoices(pdf, response as never, rows, { from: "2094-01-01", to: "2094-01-31" });
  await finished(stream);
  const bytes = Buffer.concat(chunks).toString("latin1");
  assert.match(bytes, /^%PDF/); assert.ok((bytes.match(/\/Type \/Page\b/g) || []).length > 1);
  assert.ok(captured.some(([label]) => label.includes("SYN-INVOICE-104")));
  assert.ok(captured.some(([label, value]) => label === "Balance for selected invoices" && value === "21.00"));
  assert.doesNotMatch(JSON.stringify(captured), /777\.77|supplierCost/);
  assert.equal(headers["Cache-Control"], "private, no-store");
  await assert.rejects(printCustomerInvoices(pdf, { setHeader: () => assert.fail("oversized PDF sent") } as never, Array(1001).fill(rows[0]), {}), { status: 400 });
});
import { ReportsService } from "./reports.service";
import { AccountingService } from "../finance/accounting.service";
import { ResourcesService } from "../resources/resources.service";
import { ExportController } from "./misc.controller";
import { invoiceLines, sumMoney } from "../finance/invoice-lines";

test("invoice totals preserve cents and reject invalid quantities, precision and range", () => {
  const rows = invoiceLines([{ description: "One", unitPrice: "0.10" }, { description: "Two", unitPrice: "0.20" }]);
  assert.equal(sumMoney(rows.map(row => row.amount)).toFixed(2), "0.30");
  for (const qty of [0, -1, 1.5, 2147483648]) assert.throws(() => invoiceLines([{ description: "Invalid", unitPrice: "1", qty }]));
  for (const unitPrice of ["0.001", "99999999999999999.00", "-1"]) assert.throws(() => invoiceLines([{ description: "Invalid", unitPrice }]));
});

test("trial balance and profit/loss each aggregate all accounts in one exact grouped query", async () => {
  let calls = 0;
  const service = new AccountingService({ chartOfAccount: { findMany: async () => [{ id: "income", code: "4100", name: "Income", type: "REVENUE" }, { id: "expense", code: "5100", name: "Expense", type: "EXPENSE" }] }, journalLine: { groupBy: async (query: { by: string[]; where: { journal: { status: { in: string[] } } } }) => {
    calls++; assert.deepEqual(query.by, ["accountId"]); assert.deepEqual(query.where.journal.status.in, ["POSTED", "REVERSED"]);
    return [{ accountId: "income", _sum: { credit: "0.30", debit: "0.00" } }, { accountId: "expense", _sum: { debit: "0.10", credit: "0.00" } }];
  } } } as never, {} as never, {} as never);
  const trial = await service.trialBalance(); assert.equal(calls, 1); assert.equal(trial.totals.credit, "0.30");
  const profit = await service.profitLoss(new Date("2099-01-01"), new Date("2099-12-31")); assert.equal(calls, 2); assert.equal(profit.net, "0.20");
});

test("authorized CSV export includes 101 and 5000 rows and rejects 5001 before sending", async () => {
  for (const size of [101, 5000, 5001]) {
    const records = Array.from({ length: size }, (_, i) => ({ id: String(i).padStart(5, "0"), fullName: i === 0 ? "=UNTRUSTED()" : `Synthetic ${i}` }));
    const resources = new ResourcesService({ customer: { count: async () => records.length, findMany: async (q: { skip: number; take: number }) => records.slice(q.skip, q.skip + q.take) } } as never, {} as never, {} as never);
    let sent = "";
    const run = new ExportController(resources).csv("customers", {}, { user: { id: "synthetic", isSuperAdmin: true, branchIds: [] } } as never, { setHeader: () => {}, send: (text: string) => { sent = text; } } as never);
    if (size > 5000) { await assert.rejects(run, { status: 400 }); assert.equal(sent, ""); }
    else { await run; assert.equal(sent.split("\r\n").length - 1, size); assert.ok(sent.includes("'=UNTRUSTED()")); }
  }
});

test("hotel room and approval-group report sales preserve fractional cents without binary residuals", async () => {
  const empty = { findMany: async () => [] };
  const room = (amount: string) => ({ sellingPrice: amount, roomTypeId: "synthetic-room", pax: [] });
  const segment = (rooms: ReturnType<typeof room>[]) => ({ hotel: { name: "Synthetic hotel", city: "Makkah" }, hotelId: "synthetic", booking: { bookingNumber: "SYN", customerId: "synthetic", customer: { fullName: "Synthetic" } }, rooms, checkIn: new Date("2050-01-01"), checkOut: new Date("2050-01-02"), nights: 1, status: "BOOKED" });
  const db = { hotelStaySegment: { findMany: async () => [segment([room("0.10"), room("0.20")]), segment([room("0.10")]), segment([room("0.20")])] }, hotelBooking: empty, ticketSale: empty, umrahBooking: { findMany: async () => [{status:"CONFIRMED",net:"0.10"},{status:"CONFIRMED",net:"0.20"}] } };
  const reports = new ReportsService(db as never, {} as never);
  const hotel = await reports.run("hotel-detail-3", {});
  assert.equal(hotel.rows[0].sale, "0.60");
  assert.equal(hotel.totals.sale, "0.60");
  const approvals = await reports.run("approval-booking", {});
  assert.equal(approvals.rows[0].sale, "0.30");
  assert.equal(approvals.totals.sale, "0.30");
});

test("service report filters distinguish duplicate hotel names and keep customer/status scope through export", async () => {
  const segments = [
    { hotelId: "hotel-a", customerId: "customer-a", status: "BOOKED", reference: "STAY-A" },
    { hotelId: "hotel-b", customerId: "customer-b", status: "Confirmed", reference: "STAY-B" },
  ].map(row => ({ ...row, hotel: { name: "Shared synthetic hotel name", city: "Makkah" }, bookingId: row.reference, booking: { bookingNumber: row.reference, customerId: row.customerId, customer: { fullName: row.customerId } }, rooms: [{ sellingPrice: "0.10", roomTypeId: "room", pax: [] }], checkIn: new Date("2050-01-05"), checkOut: new Date("2050-01-07"), nights: 2 }));
  let reads = 0;
  const empty = { findMany: async () => [] };
  const db = { hotelStaySegment: { findMany: async () => { reads++; return segments; } }, hotelBooking: empty, umrahBooking: empty };
  const reports = new ReportsService(db as never, {} as never);
  const filters = { hotelId: "hotel-b", customerId: "customer-b", status: " confirmed ", from: "2050-01-01", to: "2050-01-10" };
  const selected = await reports.run("makkah-checkin", filters);
  assert.deepEqual(selected.rows.map(row => row.reference), ["STAY-B"]);
  assert.equal(selected.rows[0].status, "Confirmed");
  assert.equal((await reports.run("hotel-full", filters)).rows[0].reference, "STAY-B");
  assert.deepEqual((await reports.run("hotel-full", { ...filters, format: "csv", pageSize: "50000" })).rows.map(row => row.reference), ["STAY-B"]);
  assert.equal((await reports.run("occ-makkah", filters)).rows[0].bookings, 1);
  for (const changed of [{ customerId: "customer-a" }, { status: "BOOKED" }, { from: "2050-01-08", to: "2050-01-10" }]) assert.equal((await reports.run("makkah-checkin", { ...filters, ...changed })).total, 0);
  const before = reads;
  for (const changed of [{ hotelId: "bad/id" }, { customerId: "bad/id" }, { status: "<invalid>" }]) await assert.rejects(reports.run("hotel-full", { ...filters, ...changed }), { status: 400 });
  assert.equal(reads, before);
});

test("approval status filters match saved statuses without case-sensitive omissions", async () => {
  const empty = { findMany: async () => [] };
  const db = { umrahBooking: { findMany: async () => [{ status: "CONFIRMED", net: "0.10" }, { status: "DRAFT", net: "0.20" }] }, hotelBooking: empty, ticketSale: empty,
    umrahBookingPassenger: { findMany: async () => [{ booking: { status: "CONFIRMED" } }, { booking: { status: "DRAFT" } }] } };
  const reports = new ReportsService(db as never, {} as never);
  const booking = await reports.run("approval-booking", { status: " confirmed " });
  assert.equal(booking.total, 1); assert.equal(booking.rows[0].sale, "0.10");
  assert.deepEqual((await reports.run("approval-pax", { status: "confirmed" })).rows, [{ status: "CONFIRMED", count: 1 }]);
  assert.equal((await reports.run("approval-booking", { status: "ALL" })).total, 2);
});

test("settled posted receivables never fall back to unposted booking estimates", async () => {
  const service = new ReportsService({} as never, { arAp: async () => [] } as never);
  const result = await service.run("receivables", {});
  assert.deepEqual(result.rows, []);
  assert.equal(result.totals.debit, "0.00");
});

test("transport daily sales use selling value and exact decimal daily/report totals", async () => {
  const db = { $queryRaw: async (sql: TemplateStringsArray) => {
    assert.match(sql.join("?"), /GROUP BY day/);
    return [{ date: "2050-01-01", count: 1, sale: "0.10", cost: "0.03", paid: "0.01" }, { date: "2050-01-02", count: 1, sale: "0.20", cost: "0.04", paid: "0.02" }];
  } };
  const result = await new ReportsService(db as never, {} as never).run("daily-sale", {});
  assert.equal(result.rows[0].sale, "0.10");
  assert.equal(result.rows[0].profit, "0.07");
  assert.equal(result.totals.sale, "0.30");
  assert.equal(result.rows[1].profit, "0.16");
});

test("party ledger running totals preserve exact cents across receipt and credit entries", async () => {
  const rows = [{ debit: "0.10", credit: "0" }, { debit: "0.20", credit: "0" }, { debit: "0", credit: "0.30" }].map(row => ({ ...row, journal: { date: new Date("2050-01-01"), entryNumber: "SYN", memo: "Synthetic" }, account: { code: "1300" } }));
  const db = { journalLine: { findMany: async () => rows } };
  const ledger = await new AccountingService(db as never, {} as never, {} as never).partyLedger("customer", "synthetic");
  assert.deepEqual(ledger.map(row => row.running), ["0.10", "0.30", "0.00"]);
});

import { printAccountingReport } from "./report-pdf";
test("detailed statement PDF renders complete travel columns and exact balances using existing internal export",async()=>{
  const captured:string[][]=[];
  class StatementPdf extends DocumentPdfService {
    override writeKV(doc:PDFKit.PDFDocument,rows:[string,string][]) { captured.push(...rows); super.writeKV(doc,rows); }
  }
  const pdf=new StatementPdf({companySettings:{findFirst:async()=>null}} as never);
  const stream=new PassThrough(),chunks:Buffer[]=[],headers:Record<string,unknown>={};stream.on("data",chunk=>chunks.push(chunk));
  const response=Object.assign(stream,{setHeader:(name:string,value:unknown)=>{headers[name]=value;}});
  const rows=[{entry:"Opening",balance:"0.10"},{entry:"SYN-J",debit:"0.20",credit:"0.00",balance:"0.30",ticketNumber:"001234",pnr:"SYN-PNR",travelDateUTC:"2095-01-02",airline:"Synthetic airline",sector:"SYN-A/SYN-B"},{entry:"Closing",balance:"0.30"}];
  await printAccountingReport(pdf,response as never,"customer-ledger","Customer detailed statement",{rows,total:3,dateBasis:"Same posted ledger, current source metadata"},{view:"detailed"});await finished(stream);
  assert.match(Buffer.concat(chunks).toString("latin1"),/^%PDF/);
  assert.ok(captured.some(([k,v])=>k==="ticket Number"&&v==="001234"));
  assert.ok(captured.some(([k,v])=>k==="pnr"&&v==="SYN-PNR"));
  assert.ok(captured.some(([k,v])=>k==="balance"&&v==="0.30"));
  assert.equal(headers["Cache-Control"],"private, no-store");
});

test("section summary PDF preserves distinct voucher counts, signed net and full opening/closing",async()=>{
  const captured:string[][]=[];
  class SummaryPdf extends DocumentPdfService { override writeKV(doc:PDFKit.PDFDocument,rows:[string,string][]) {captured.push(...rows);super.writeKV(doc,rows);} }
  const pdf=new SummaryPdf({companySettings:{findFirst:async()=>null}} as never),stream=new PassThrough(),chunks:Buffer[]=[],headers:Record<string,unknown>={};stream.on("data",chunk=>chunks.push(chunk));
  const response=Object.assign(stream,{setHeader:(k:string,v:unknown)=>{headers[k]=v;}});
  const rows=[{section:"Opening",balance:"1.10",debit:"0.00",credit:"0.00",vouchers:0},{section:"ticket",type:"REVERSAL",debit:"0.00",credit:"0.15",net:"-0.15",vouchers:1,lines:2,balance:"0.95"},{section:"Closing",balance:"0.95",debit:"0.00",credit:"0.00",vouchers:0}];
  await printAccountingReport(pdf,response as never,"customer-ledger","Section summaries",{rows,total:3,dateBasis:"Recorded module/type; section-order balance"},{view:"summary"});await finished(stream);
  assert.match(Buffer.concat(chunks).toString("latin1"),/^%PDF/);assert.ok(captured.some(([k,v])=>k==="net"&&v==="-0.15"));assert.ok(captured.some(([k,v])=>k==="vouchers"&&v==="1"));assert.ok(captured.some(([k,v])=>k==="section"&&v==="Closing"));assert.equal(headers["Cache-Control"],"private, no-store");
});
