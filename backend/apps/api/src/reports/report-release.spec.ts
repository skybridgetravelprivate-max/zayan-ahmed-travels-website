import {transformReport,runStudioQuery} from "./studio-query";
import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { ReportsService } from "./reports.service";
import { ReportsController } from "./misc.controller";
import { reportCsv } from "./csv";
import { printAccountingReport } from "./report-pdf";
import { consultantActivity } from "./consultant-activity";

test("consultant report rejects invalid date/reference inputs before querying private ledger data", async () => {
  const db = { $queryRaw: () => assert.fail("Invalid filters queried ledger") };
  for (const q of [{}, { from: "2035-01-01", to: "2035-02-30" }, { from: "2035-02-01", to: "2035-01-01" }, { from: "2035-01-01", to: "2036-02-01" }, { from: "2035-01-01", to: "2035-01-01", consultantId: "bad/id" }] as Record<string,string>[]) await assert.rejects(consultantActivity(db as never, q), { status: 400 });
});

test("consultant grouped totals retain cents beyond a single database amount's magnitude", async () => {
  const rows = await consultantActivity({ $queryRaw: async () => [{ date: "2035-01-01", consultant: "Synthetic", voucher: "SYN", type: "TICKET", manualReference: "", buying: "0.01", selling: "999999999999999999999.99", sources: "1000" }] } as never, { from: "2035-01-01", to: "2035-01-01" });
  assert.equal(rows[0].profit, "999999999999999999999.98");
  assert.equal(rows[0].commission, "Not recorded");
});

test("internal report PDF preserves complete exact rows, basis and reconciliation warning without customer acknowledgement", async () => {
  const output: string[] = [], pairs: [string, string][] = [];
  let options: unknown;
  const doc = { y: 200, page: { height: 842, margins: { bottom: 64 } },
    font() { return this; }, fontSize() { return this; }, moveDown() { return this; },
    text(value: string) { output.push(value); return this; }, heightOfString() { return 12; }, addPage() { return this; } };
  const pdf = { pipeA4: async (_res: unknown, _name: unknown, _mode: unknown, draw: (d: typeof doc) => void, config: unknown) => { options = config; draw(doc); }, writeKV: (_doc: unknown, rows: [string, string][]) => pairs.push(...rows) };
  await printAccountingReport(pdf as never, {} as never, "balance-sheet", "Balance sheet", {
    total: 2, dateBasis: "Posted cutoff basis", check: { positionBalanced: false, positionDifference: "0.01" },
    rows: [{ account: "001234", amount: new Prisma.Decimal("90071992547409.91"), date: new Date("2098-01-01Z") }, { account: "SECOND", amount: "0.10", note: "All final fields" }],
  }, { to: "2098-01-31" });
  assert.ok(output.includes("Record 1 of 2") && output.includes("Record 2 of 2"));
  assert.ok(output.includes("Posted cutoff basis")); assert.match(output.join(" "), /WARNING.*0\.01/);
  assert.ok(pairs.some(([key, value]) => key === "amount" && value === "90071992547409.91"));
  assert.ok(pairs.some(([key, value]) => key === "account" && value === "001234"));
  assert.ok(pairs.some(([key, value]) => key === "date" && value === "2098-01-01T00:00:00.000Z"));
  assert.deepEqual(options, { includeCompanyTerms: false, internalReport: true });
});

test("report PDF rejects incomplete, oversized and unsupported data before opening the PDF", async () => {
  let opened = false;
  const pdf = { pipeA4: () => { opened = true; } };
  for (const data of [
    { total: 2, rows: [{}] }, { total: 251, rows: Array.from({ length: 251 }, () => ({})) },
    { total: 1, rows: [{ invalid: { nested: true } }] }, { total: 1, rows: [{ invalid: Infinity }] },
    { total: 1, rows: [{ long: "x".repeat(4001) }] },
    { total: 1, rows: [Object.fromEntries(Array.from({ length: 41 }, (_, i) => ["field" + i, "x"]))] },
  ]) await assert.rejects(printAccountingReport(pdf as never, {} as never, "test", "Test", data, {}), { status: 400 });
  assert.equal(opened, false);
});

test("internal PDF export reads the complete report rather than the requested pagination", async () => {
  const db = { companySettings: { findFirst: async () => { throw new Error("Synthetic print boundary"); } } };
  const service = new ReportsService({} as never, {} as never);
  let received: unknown;
  Object.assign(service, { run: async (_key: string, query: unknown) => { received = query; return { rows: [], total: 0 }; } });
  await assert.rejects(new ReportsController(db as never, service).run("voucher-activity", { format: "pdf", page: "9", pageSize: "1", from: "2098-01-01", to: "2098-01-31" }, {} as never), /Synthetic print boundary/);
  assert.deepEqual(received, { format: "csv", page: "1", pageSize: "50000", from: "2098-01-01", to: "2098-01-31" });
});

test("report CSV exports 251 rows once, quotes embedded quotes/newlines and neutralises formula text", async () => {
  const service = new ReportsService({} as never, {} as never);
  let reads = 0;
  Object.assign(service, { receivables: async () => { reads++; return Array.from({ length: 251 }, (_, i) => ({ party: i === 0 ? 'A,"B"\nC' : `Synthetic ${i}`, debit: "0.01" })); } });
  let output = "";
  await new ReportsController({} as never, service).run("receivables", { format: "csv" }, { setHeader() {}, send(value: string) { output = value; } } as never);
  assert.equal(reads, 1); assert.match(output, /Synthetic 250/); assert.match(output, /"A,""B""\nC"/);
  assert.match(reportCsv([{ text: "=1+1", negativeAmount: -1 }]), /"'=1\+1","-1"/);
});

test("oversized CSV rejects explicitly; invalid dates/report names/pagination cannot silently succeed", async () => {
  const service = new ReportsService({} as never, {} as never);
  Object.assign(service, { receivables: async () => Array.from({ length: 50001 }, () => ({})) });
  await assert.rejects(service.run("receivables", { format: "csv" }), /50000/);
  for (const q of [{ from: "2026-02-30" }, { from: "2026-12-10", to: "2026-01-01" }, { page: "NaN" }] as Record<string,string>[]) await assert.rejects(service.run("receivables", q));
  await assert.rejects(service.run("unknown", {}));
});

test("CSV serializes dates and exact decimals without adding JSON quotes", () => {
  const result = reportCsv([{
    date: new Date("2026-11-09T08:00:00.000Z"),
    account: "001234",
    amount: new Prisma.Decimal("99999999999999.99"),
    invalid: new Date(NaN),
  }]);
  assert.equal(result, '"date","account","amount","invalid"\r\n"2026-11-09T08:00:00.000Z","001234","99999999999999.99",""');
});

test("mixed stay representations include legacy rows once and keep hotels separate", async () => {
  const d = new Date("2050-01-01"), end = new Date("2050-01-02");
  let query: unknown;
  const hotel = { name: "Same hotel display name", city: "Makkah" };
  const db = { hotelStaySegment: { findMany: async () => [{ bookingId: "segmented", hotel, hotelId: "hotel-a", booking: { bookingNumber: "SYN-A", customerId: "a", customer: null }, rooms: [{ sellingPrice: "99999999999999.99", roomTypeId: "quad", pax: [] }], checkIn: d, checkOut: end, nights: 1, status: "Pending" }] }, hotelBooking: { findMany: async (args: unknown) => { query = args; return [{ id: "legacy", hotel: { ...hotel }, hotelId: "hotel-b", checkIn: d, checkOut: end, nights: 1, rooms: 2, net: "0.01", bookingNumber: "SYN-B" }]; } } };
  const service = new ReportsService(db as never, {} as never);
  const details = await service.run("hotel-detail-2", {});
  assert.equal(details.rows.length, 2); assert.equal(details.totals.rooms, 3);
  assert.deepEqual((query as { where: { id: unknown } }).where.id, { notIn: ["segmented"] });
  const amounts = await service.run("hotel-detail-3", {});
  // Large values must survive the full report aggregation contract as strings.
  assert.equal(amounts.totals.sale, "100000000000000.00");
});

test("approval report publishes its existing UTC booking-creation date basis and exact totals", async () => {
  const queries: unknown[] = [];
  const findMany = async (args: unknown) => { queries.push(args); return []; };
  const db = { umrahBooking: { findMany: async (args: unknown) => { queries.push(args); return [{ net: "99999999999999.99", status: "CONFIRMED" }]; } }, hotelBooking: { findMany }, ticketSale: { findMany } };
  const result = await new ReportsService(db as never, {} as never).run("approval-booking", { from: "2050-01-01", to: "2050-01-31" });
  assert.equal(result.dateBasis, "booking.createdAt (UTC)"); assert.equal(result.totals.sale, "99999999999999.99");
  assert.equal((queries[0] as { where: { createdAt: { lte: Date } } }).where.createdAt.lte.toISOString(), "2050-01-31T23:59:59.999Z");
});

test("saved query uses complete bounded rows and exact decimals without mutating source",()=>{const rows=[{account:"A",debit:"9007199254740993.01",credit:"0"},{account:"A",debit:"0.09",credit:"0"},{account:"B",debit:"2",credit:"0"}],snapshot=JSON.stringify(rows);const query={filters:[],groupBy:"account",metrics:[{column:"debit",operation:"sum" as const},{column:"credit",operation:"count" as const}],sort:"sum_debit",direction:"desc" as const,limit:1};const result=transformReport(rows,query);assert.deepEqual(result.rows,[{group:"A",sum_debit:"9007199254740993.1",count_credit:"2"}]);assert.equal(result.truncated,true);assert.equal(result.outputRows,2);assert.equal(JSON.stringify(rows),snapshot);assert.throws(()=>transformReport(Array(5001).fill(rows[0]),query));assert.throws(()=>transformReport(rows,{...query,filters:[{column:"missing",op:"eq",value:""}]}));assert.throws(()=>transformReport(rows,{...query,metrics:[{column:"account",operation:"sum"}]}));assert.deepEqual(transformReport(rows,{filters:[{column:"debit",op:"gte",value:"2"}],groupBy:"",metrics:[],sort:"debit",direction:"asc",limit:20}).rows,[rows[2],rows[0]]);});

test("saved query AND/OR selection preserves exact grouped values, row counts and bounds",()=>{
 const rows=[{account:"A",debit:"9007199254740993.01"},{account:"A",debit:"0.09"},{account:"B",debit:"2"},{account:"C",debit:"4"}],before=JSON.stringify(rows),q={filters:[{column:"account",op:"eq" as const,value:"A"},{column:"account",op:"eq" as const,value:"B"}],groupBy:"account",metrics:[{column:"debit",operation:"sum" as const}],sort:"sum_debit",direction:"desc" as const,limit:20};
 assert.equal(transformReport(rows,q).matchedRows,0);assert.deepEqual(transformReport(rows,{...q,match:"all"}),transformReport(rows,q));const any=transformReport(rows,{...q,match:"any"});assert.equal(any.matchedRows,3);assert.equal(any.sourceRows,4);assert.equal(any.outputRows,2);assert.deepEqual(any.rows,[{group:"A",sum_debit:"9007199254740993.1"},{group:"B",sum_debit:"2"}]);assert.equal(JSON.stringify(rows),before);assert.equal(transformReport(rows,{...q,match:"any",limit:1}).truncated,true);for(const match of ["all","any"] as const)assert.equal(transformReport(rows,{...q,match,filters:[]}).matchedRows,4);assert.throws(()=>transformReport(rows,{...q,match:"any",filters:[...q.filters,{column:"missing",op:"eq",value:"x"}]}));assert.throws(()=>transformReport(Array(5001).fill(rows[0]),{...q,match:"any"}));
});

test("grouped minima and maxima retain signed exact observed values rather than a zero seed",()=>{
 const rows=[{account:"A",amount:"9007199254740993.01"},{account:"A",amount:"9007199254740993.02"},{account:"B",amount:"-0.000000000009"},{account:"B",amount:"-0.000000000001"},{account:"C",amount:"0"}],before=JSON.stringify(rows),q={filters:[],groupBy:"account",metrics:[{column:"amount",operation:"min" as const},{column:"amount",operation:"max" as const},{column:"amount",operation:"count" as const}],sort:"group",direction:"asc" as const,limit:20};const result=transformReport(rows,q);assert.deepEqual(result.rows,[{group:"A",min_amount:"9007199254740993.01",max_amount:"9007199254740993.02",count_amount:"2"},{group:"B",min_amount:"-0.000000000009",max_amount:"-0.000000000001",count_amount:"2"},{group:"C",min_amount:"0",max_amount:"0",count_amount:"1"}]);assert.equal(JSON.stringify(rows),before);const huge="999999999999999999999999999999.999999999999",small="999999999999999999999999999999.999999999998";assert.deepEqual(transformReport([{account:"Huge",amount:huge},{account:"Huge",amount:small}],{...q,metrics:q.metrics.slice(0,2)}).rows,[{group:"Huge",min_amount:small,max_amount:huge}]);assert.deepEqual(transformReport([],q).rows,[]);assert.equal(transformReport(rows,{...q,sort:"max_amount",direction:"desc"}).rows[0].group,"A");assert.equal(transformReport(rows,{...q,limit:1}).truncated,true);for(const operation of ["min","max"] as const){assert.throws(()=>transformReport([{account:"Bad",amount:"text"}],{...q,metrics:[{column:"amount",operation}]}));assert.throws(()=>transformReport(rows,{...q,metrics:[{column:"missing",operation}]}));}assert.deepEqual(transformReport(rows,{...q,filters:[{column:"account",op:"eq",value:"A"}]}).rows,[result.rows[0]]);
});

test("saved query sums preserve the full bounded precision, signed cancellation and numeric carry sorting",()=>{
 const precision=Prisma.Decimal.precision,q={filters:[],groupBy:"account",metrics:[{column:"amount",operation:"sum" as const}],sort:"sum_amount",direction:"asc" as const,limit:20};
 const value="123456789012345678901234567890.123456789012",rows=[{account:"A",amount:value},{account:"A",amount:"0.000000000001"},{account:"B",amount:value},{account:"B",amount:"-"+value},{account:"B",amount:"-0.000000000001"}],before=JSON.stringify(rows);
 assert.deepEqual(transformReport(rows,q).rows,[{group:"B",sum_amount:"-0.000000000001"},{group:"A",sum_amount:"123456789012345678901234567890.123456789013"}]);assert.equal(JSON.stringify(rows),before);
 const maximum="999999999999999999999999999999.999999999999",scaled=BigInt(maximum.replace(".",""))*5000n,digits=scaled.toString(),expected=(digits.slice(0,-12)+"."+digits.slice(-12)).replace(/0+$/,"").replace(/\.$/,"");
 assert.deepEqual(transformReport(Array.from({length:5000},()=>({account:"A",amount:maximum})),q).rows,[{group:"A",sum_amount:expected}]);
 const carried=[{account:"A",amount:maximum},{account:"A",amount:"0.000000000001"},{account:"B",amount:maximum},{account:"B",amount:maximum}];assert.deepEqual(transformReport(carried,q).rows,[{group:"A",sum_amount:"1000000000000000000000000000000"},{group:"B",sum_amount:"1999999999999999999999999999999.999999999998"}]);assert.deepEqual(transformReport(carried,{...q,direction:"desc"}).rows.map(r=>r.group),["B","A"]);
 const numericCarry=[...Array.from({length:2},()=>({account:"A",amount:maximum})),...Array.from({length:11},()=>({account:"B",amount:maximum}))];assert.deepEqual(transformReport(numericCarry,q).rows.map(r=>r.group),["A","B"]);assert.deepEqual(transformReport(numericCarry,{...q,direction:"desc"}).rows.map(r=>r.group),["B","A"]);
 for(const amount of ["1000000000000000000000000000000","0.0000000000001","Infinity"])assert.throws(()=>transformReport([{account:"A",amount}],q));assert.throws(()=>transformReport(Array(5001).fill(rows[0]),q));assert.equal(Prisma.Decimal.precision,precision);
 assert.ok(reportCsv(transformReport(rows,q).rows).includes("123456789012345678901234567890.123456789013"));
});

test("grouped output conditions run after complete exact aggregation and before ordering and limits",()=>{
 const rows=[{account:"A",amount:"0.04"},{account:"A",amount:"0.06"},{account:"B",amount:"0.2"},{account:"C",amount:"-0.1"}],before=JSON.stringify(rows),q={filters:[],groupBy:"account",metrics:[{column:"amount",operation:"sum" as const}],sort:"sum_amount",direction:"desc" as const,limit:1};
 const result=transformReport(rows,{...q,having:[{column:"sum_amount",op:"gte",value:"0.1"},{column:"sum_amount",op:"lte",value:"0.1"}]});assert.deepEqual(result.rows,[{group:"A",sum_amount:"0.1"}]);assert.equal(result.groupedRows,3);assert.equal(result.sourceRows,4);assert.equal(result.matchedRows,4);assert.equal(result.outputRows,1);assert.equal(result.truncated,false);
 const all=transformReport(rows,q),emptyConditions=transformReport(rows,{...q,having:[]});assert.equal(Object.hasOwn(all,"groupedRows"),false);assert.deepEqual({...emptyConditions,groupedRows:undefined},{...all,groupedRows:undefined});assert.equal(emptyConditions.groupedRows,3);
 assert.deepEqual(transformReport(rows,{...q,having:[{column:"group",op:"contains",value:"a"}]}).rows,result.rows);assert.equal(transformReport(rows,{...q,having:[{column:"group",op:"eq",value:"A"}]}).outputRows,1);assert.equal(transformReport(rows,{...q,having:[{column:"sum_amount",op:"lte",value:"-0.1"}]}).rows[0].group,"C");assert.equal(transformReport(rows,{...q,having:[{column:"sum_amount",op:"gte",value:"1"}]}).groupedRows,3);assert.equal(transformReport(rows,{...q,having:[{column:"sum_amount",op:"gte",value:"1"}]}).outputRows,0);assert.equal(transformReport([], {...q,having:[{column:"sum_amount",op:"gte",value:"1"}]}).groupedRows,0);
 for(const input of [rows,[]])assert.throws(()=>transformReport(input,{...q,having:[{column:"missing",op:"eq",value:""}]}));assert.throws(()=>transformReport(rows,{...q,groupBy:"",metrics:[],having:[]}));assert.throws(()=>transformReport(rows,{...q,having:[{column:"group",op:"gte",value:"1"}]}));
 const maximum="999999999999999999999999999999.999999999999",carried=[{account:"A",amount:maximum},{account:"A",amount:"0.000000000001"}];assert.equal(transformReport(carried,{...q,having:[{column:"sum_amount",op:"gte",value:"1000000000000000000000000000000"}]}).outputRows,1);assert.equal(transformReport(carried,{...q,having:[{column:"sum_amount",op:"gte",value:"1000000000000000000000000000000.000000000001"}]}).outputRows,0);
 const bounded=Array.from({length:201},(_,i)=>({account:String(i),amount:"1"}));assert.throws(()=>transformReport(bounded,{...q,having:[{column:"group",op:"eq",value:"0"}]}),/200 groups/);assert.equal(JSON.stringify(rows),before);
});

test("saved query exports bind published definitions and strip version from native filters",async()=>{
 const content={schemaVersion:1,category:"page",title:"Studio",summary:"",body:"",eyebrow:"",image:"",imageAlt:"",actionLabel:"",actionHref:"",sections:[],studioBuilders:{dashboard:{order:["overview","balances","vouchers","previews"],hidden:[]},workflows:[],reports:[{id:"r-version",title:"Bound export",report:"trial-balance",columns:[]}]}};let version=7,calls=0,received:unknown;const db={cmsPage:{async findUnique(){return {status:"PUBLISHED",published:content,publishedVersion:version};}}},reports={async run(_key:string,q:unknown){calls++;received=q;return {rows:[{account:"A",debit:"1"}],total:1,totals:{debit:"1"}};}};
 const input={to:"2035-01-01",definitionVersion:"7",format:"csv"},before=JSON.stringify(input);assert.equal((await runStudioQuery(db as never,reports as never,"r-version",input)).definitionVersion,7);assert.deepEqual(received,{to:"2035-01-01",format:"csv",page:"1",pageSize:"5000"});assert.equal(JSON.stringify(input),before);version=8;await assert.rejects(runStudioQuery(db as never,reports as never,"r-version",input),{status:409});assert.equal(calls,1);for(const value of ["0","01","-1","1.5","NaN","9007199254740992",null,[]])await assert.rejects(runStudioQuery(db as never,reports as never,"r-version",{definitionVersion:value} as never),{status:400});assert.equal(calls,1);assert.equal((await runStudioQuery(db as never,reports as never,"r-version",{definitionVersion:"8"})).definitionVersion,8);assert.equal((await runStudioQuery(db as never,reports as never,"r-version",{})).definitionVersion,8);
});

test("strict and negative saved conditions retain exact boundaries, null text semantics and grouped output order",()=>{
 const rows=[{account:"Alpha",amount:"9007199254740993.000000000001"},{account:"beta",amount:"9007199254740993.000000000002"},{account:null,amount:"-0.000000000001"}],before=JSON.stringify(rows),q={filters:[],groupBy:"",metrics:[],sort:"",direction:"asc" as const,limit:100};
 for(const [op,expected] of [["gt",[rows[1]]],["gte",rows.slice(0,2)],["lt",[rows[2]]],["lte",[rows[0],rows[2]]]] as const)assert.deepEqual(transformReport(rows,{...q,filters:[{column:"amount",op,value:"9007199254740993.000000000001"}]}).rows,expected);
 assert.deepEqual(transformReport(rows,{...q,filters:[{column:"account",op:"neq",value:"Alpha"}]}).rows,[rows[1],rows[2]]);assert.deepEqual(transformReport(rows,{...q,filters:[{column:"account",op:"notContains",value:"ALP"}]}).rows,[rows[1],rows[2]]);assert.deepEqual(transformReport(rows,{...q,filters:[{column:"account",op:"neq",value:""}]}).rows,rows.slice(0,2));assert.equal(transformReport(rows,{...q,filters:[{column:"account",op:"notContains",value:""}]}).rows.length,0);
 const grouped={...q,groupBy:"account",metrics:[{column:"amount",operation:"sum" as const}],having:[{column:"sum_amount",op:"gt" as const,value:"9007199254740993.000000000001"}]};assert.deepEqual(transformReport(rows,grouped).rows,[{group:"beta",sum_amount:"9007199254740993.000000000002"}]);assert.deepEqual(transformReport(rows,{...grouped,having:[{column:"group",op:"notContains",value:"BETA"}]}).rows,[{group:"Alpha",sum_amount:"9007199254740993.000000000001"},{group:"",sum_amount:"-0.000000000001"}]);assert.equal(JSON.stringify(rows),before);assert.throws(()=>transformReport(rows,{...q,filters:[{column:"account",op:"gt",value:"0"}]}),/bounded decimal/);
});
