import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import type { Response } from "express";
import { foreignLinePricing } from "../../../../packages/config/foreign-pricing.cjs";
import { ReportsService } from "./reports.service";
import { ReportsController } from "./misc.controller";

test("PG17 five party reports reconcile isolated fixtures and export without changing records", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async t => {
  const raw = process.env.ZAT_SYNTHETIC_DATABASE_URL!;
  const url = new URL(raw);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/zat_synthetic_party_reports_20261221");
  assert.equal(process.env.DATABASE_URL, raw);
  const db = new PrismaClient({ datasourceUrl: raw });
  try {
    const [version] = await db.$queryRaw<{ version: number }[]>`SELECT current_setting('server_version_num')::int AS version`;
    assert.ok(version.version >= 170000 && version.version < 180000);
    const customer = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "=Synthetic customer, quoted" } });
    const otherCustomer = await db.customer.create({ data: { customerNumber: randomUUID(), fullName: "Other synthetic customer" } });
    const supplier = await db.supplier.create({ data: { name: "=Synthetic supplier, quoted" } });
    const otherSupplier = await db.supplier.create({ data: { name: "Other synthetic supplier" } });
    const account = (code: string, type: "ASSET" | "LIABILITY" | "REVENUE") => db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, name: "Synthetic " + code, type } });
    const ar = await account("1300", "ASSET"), ap = await account("2100", "LIABILITY"), contra = await account("1100", "ASSET");
    const post = async (partyType: "customer" | "supplier", partyId: string, amount: string, date: string, credit = false, currency?: string, status: "POSTED" | "REVERSED" | "DRAFT" = "POSTED", source?: { module: string; id: string; kind: string }, roe = credit ? "3" : "2") => {
      const pricing = currency ? foreignLinePricing({ currency, amount, roe, action: "MULTIPLY" }) : undefined;
      const base = pricing?.baseAmount ?? amount;
      const isCredit = partyType === "supplier" ? !credit : credit;
      return db.journalEntry.create({ data: {
        entryNumber: randomUUID(), date: new Date(date), status, module: source?.module ?? "accounts", sourceId: source?.id ?? randomUUID(), kind: source?.kind ?? "MANUAL", memo: "=Synthetic ledger text",
        lines: { create: [
          { accountId: partyType === "customer" ? ar.id : ap.id, partyType, partyId, debit: isCredit ? "0" : base, credit: isCredit ? base : "0", ...(pricing ? { foreignPricing: pricing } : {}) },
          { accountId: contra.id, debit: isCredit ? base : "0", credit: isCredit ? "0" : base },
        ] },
      } });
    };
    for (const [kind, party, other] of [["customer", customer, otherCustomer], ["supplier", supplier, otherSupplier]] as const) {
      await post(kind, party.id, "10.10", "2092-12-31T23:59:59.999Z", false, "SAR");
      await post(kind, party.id, "5.25", "2093-01-01T00:00:00.000Z", false, "SAR");
      await post(kind, party.id, "1.10", "2093-01-31T23:59:59.999Z", true, "SAR");
      await post(kind, party.id, "2.00", "2093-01-12T00:00:00Z", false, "SAR", "REVERSED");
      await post(kind, party.id, "2.00", "2093-01-13T00:00:00Z", true, "SAR", "POSTED", undefined, "2");
      await post(kind, party.id, "900.00", "2093-01-15T00:00:00Z", false, "USD");
      await post(kind, party.id, "0.30", "2093-01-16T00:00:00Z");
      await post(kind, party.id, "0.20", "2093-01-17T00:00:00Z", true);
      await post(kind, party.id, "999.00", "2093-01-18T00:00:00Z", false, "SAR", "DRAFT");
      await post(kind, party.id, "888.00", "2093-02-01T00:00:00Z", false, "SAR");
      await post(kind, other.id, "777.00", "2093-01-20T00:00:00Z", false, "SAR");
    }
    const general = await db.serviceInvoice.create({ data: { invoiceNumber: "=SYN-" + randomUUID(), customerId: customer.id } });
    const visa = await db.serviceInvoice.create({ data: { invoiceNumber: randomUUID(), kind: "VISA", customerId: customer.id } });
    for (const [source, module, amount] of [[general, "service", "123.45"], [visa, "visa", "1.00"]] as const) await post("customer", customer.id, amount, "2094-01-01T00:00:00Z", false, undefined, "POSTED", { module, id: source.id, kind: "SALE" });
    await post("customer", customer.id, "23.40", "2094-01-31T23:59:59.999Z", true, undefined, "POSTED", { module: "service", id: general.id, kind: "RECEIPT" });
    await post("customer", otherCustomer.id, "999.00", "2094-01-15T00:00:00Z", false, undefined, "POSTED", { module: "service", id: general.id, kind: "SALE" });
    const detailCustomer = await db.customer.create({data:{customerNumber:randomUUID(),fullName:"Synthetic detailed customer"}});
    const detailSupplier = await db.supplier.create({data:{name:"Synthetic detailed supplier"}});
    const airline = await db.airline.create({data:{code:randomUUID(),name:"Synthetic airline"}});
    const pnr = await db.pnrRecord.create({data:{pnr:"SYN-"+randomUUID()}});
    const ticketA = await db.ticketSale.create({data:{ticketNumber:"001-"+randomUUID(),customerId:detailCustomer.id,supplierId:detailSupplier.id,pnrId:pnr.id,airlineId:airline.id,sector:"SYN-A/SYN-B",departureAt:new Date("2095-02-01T12:00:00Z")}});
    const ticketB = await db.ticketSale.create({data:{ticketNumber:"002-"+randomUUID(),customerId:detailCustomer.id,pnrId:pnr.id}});
    const hotel = await db.hotel.create({data:{hotelNumber:randomUUID(),name:"Synthetic statement hotel",city:"Makkah",country:"Synthetic"}});
    const stay = await db.hotelBooking.create({data:{bookingNumber:randomUUID(),customerId:detailCustomer.id,hotelId:hotel.id,checkIn:new Date("2095-02-02"),checkOut:new Date("2095-02-03"),nights:1}});
    const trip = await db.transportBooking.create({data:{bookingNumber:randomUUID(),customerId:detailCustomer.id,tripDate:new Date("2095-02-04"),route:"Synthetic route"}});
    const pack = await db.umrahBooking.create({data:{bookingNumber:randomUUID(),customerId:detailCustomer.id,departureDate:new Date("2095-02-05")}});
    await post("customer",detailCustomer.id,"0.10","2094-12-31T23:59:59.999Z");
    const sourcePosts = [[ticketA,"ticket"],[ticketB,"ticket"],[stay,"reservation"],[trip,"transport"],[pack,"umrah"],[general,"service"],[visa,"visa"]] as const;
    for(const [row,module] of sourcePosts) await post("customer",detailCustomer.id,"0.20","2095-01-01T00:00:00Z",false,undefined,"POSTED",{module,id:row.id,kind:"SALE"});
    await post("supplier",detailSupplier.id,"0.15","2095-01-01T00:00:00Z",false,undefined,"POSTED",{module:"ticket",id:ticketA.id,kind:"COST"});
    const reversal=await post("customer",detailCustomer.id,"0.20","2095-01-02T00:00:00Z",true,undefined,"POSTED",{module:"ticket",id:ticketA.id,kind:"REVERSAL"});
    const original=await db.journalEntry.findFirstOrThrow({where:{module:"ticket",sourceId:ticketA.id,kind:"SALE"}});
    await db.journalEntry.update({where:{id:original.id},data:{status:"REVERSED"}});
    await db.journalEntry.update({where:{id:reversal.id},data:{reversedOfId:original.id}});
    await post("customer",detailCustomer.id,"0.01","2095-01-03T00:00:00Z",false,undefined,"POSTED",{module:"ticket",id:"missing-synthetic-source",kind:"SALE"});
    await post("customer",detailCustomer.id,"0.02","2095-01-04T00:00:00Z");
    const summaryCustomer=await db.customer.create({data:{customerNumber:randomUUID(),fullName:"Synthetic section summary"}});
    await post("customer",summaryCustomer.id,"1.10","2095-12-31T23:59:59.999Z");
    await db.journalEntry.create({data:{entryNumber:randomUUID(),date:new Date("2096-01-01T00:00:00Z"),status:"REVERSED",kind:"SALE",module:"ticket",lines:{create:[
      {accountId:ar.id,partyType:"customer",partyId:summaryCustomer.id,debit:"0.10",credit:"0.00"},
      {accountId:ar.id,partyType:"customer",partyId:summaryCustomer.id,debit:"0.20",credit:"0.00"},
      {accountId:contra.id,debit:"0.00",credit:"0.30"}]}}});
    await post("customer",summaryCustomer.id,"0.15","2096-01-01T00:00:00Z",true,undefined,"POSTED",{module:"ticket",id:randomUUID(),kind:"REVERSAL"});
    await post("customer",summaryCustomer.id,"0.25","2096-01-31T23:59:59.999Z");
    await post("customer",summaryCustomer.id,"99.00","2096-01-10T00:00:00Z",false,undefined,"DRAFT");
    await post("customer",summaryCustomer.id,"888.00","2096-02-01T00:00:00Z");
    await post("customer",otherCustomer.id,"999.00","2096-01-10T00:00:00Z");
    const reports = new ReportsService(db as never, {} as never), controller = new ReportsController(db as never, reports);
    const snapshot = () => Promise.all([db.journalEntry.findMany({ orderBy: { id: "asc" }, include: { lines: { orderBy: { id: "asc" } } } }), db.customer.findMany({ orderBy: { id: "asc" } }), db.supplier.findMany({ orderBy: { id: "asc" } }), db.serviceInvoice.findMany({ orderBy: { id: "asc" } }), db.auditLog.count()]);
    const before = await snapshot();
    const exported = async (key: string, query: Record<string, string>, total: number) => {
      const headers: Record<string, unknown> = {};
      let body: unknown;
      const response = { setHeader: (name: string, value: unknown) => { headers[name] = value; }, send: (value: unknown) => { body = value; }, json: (value: unknown) => { body = value; } } as unknown as Response;
      await controller.run(key, { ...query, format: "csv", page: "99", pageSize: "1" }, response);
      assert.equal(headers["Content-Type"], "text/csv");
      assert.equal(headers["Content-Disposition"], `attachment; filename="${key}.csv"`);
      assert.equal(typeof body, "string");
      assert.equal((body as string).split("\r\n").length, total + 1);
      assert.match(body as string, /'=Synthetic|'=SYN-/);
      await controller.run(key, query, response);
      assert.equal((body as { total: number }).total, total);
    };
    for (const [kind, party] of [["customer", customer], ["supplier", supplier]] as const) {
      for (const foreign of [true, false]) await t.test(`${foreign ? "foreign-" : ""}${kind}-ledger: balances, isolation, dates, pagination and CSV`, async () => {
        const key = `${foreign ? "foreign-" : ""}${kind}-ledger`, query = { partyId: party.id, from: "2093-01-01", to: "2093-01-31", ...(foreign ? { currency: "SAR" } : {}) };
        const result = await reports.run(key, query);
        assert.equal(result.rows[0].entry, "Opening");
        assert.equal(result.rows.at(-1)!.entry, "Closing");
        const sign = kind === "supplier" ? "-" : "";
        assert.equal(result.rows[0].balance, sign + (foreign ? "10.10" : "20.20"));
        assert.equal(result.rows.at(-1)!.balance, sign + (foreign ? "14.25" : "1827.50"));
        assert.equal(result.total, foreign ? 6 : 9);
        assert.ok(!JSON.stringify(result.rows).includes("777.00"));
        assert.ok(!JSON.stringify(result.rows).includes("999.00"));
        assert.ok(!JSON.stringify(result.rows).includes("888.00"));
        assert.ok(result.rows.every(row => row.account === (kind === "customer" ? customer.fullName : supplier.name)));
        assert.deepEqual((await reports.run(key, { ...query, page: "2", pageSize: "2" })).rows, result.rows.slice(2, 4));
        await exported(key, query, result.total);
        if (foreign) {
          const usd = await reports.run(key, { ...query, currency: "USD" });
          assert.equal(usd.rows.at(-1)!.balance, sign + "900.00");
          await assert.rejects(reports.run(key, { ...query, currency: "PKR" }), { status: 400 });
        }
        await assert.rejects(reports.run(key, { ...query, partyId: "" }), { status: 400 });
        await assert.rejects(reports.run(key, { ...query, partyId: "not-a-synthetic-party" }), { status: 404 });
        await assert.rejects(reports.run(key, { ...query, from: "2093-02-30" }), { status: 400 });
        await assert.rejects(reports.run(key, { ...query, from: "2093-02-01" }), { status: 400 });
      });
    }
    await t.test("customer-invoices: selected customer's linked service/visa sales and credits reconcile and export", async () => {
      const query = { partyId: customer.id, from: "2094-01-01", to: "2094-01-31" };
      const result = await reports.run("customer-invoices", query);
      assert.equal(result.total, 2);
      assert.equal(result.rows.find(row => row.service === "General")!.balance, "100.05");
      assert.equal(result.rows.find(row => row.service === "Visa")!.balance, "1.00");
      assert.equal(result.totals.debit, "124.45");
      assert.equal(result.totals.credit, "23.40");
      assert.equal((await reports.run("customer-invoices", { ...query, partyId: otherCustomer.id })).total, 0);
      assert.deepEqual((await reports.run("customer-invoices", { ...query, page: "2", pageSize: "1" })).rows, result.rows.slice(1));
      await exported("customer-invoices", query, result.total);
      await assert.rejects(reports.run("customer-invoices", { ...query, partyId: "" }), { status: 400 });
      await assert.rejects(reports.run("customer-invoices", { ...query, partyId: "missing" }), { status: 404 });
    });
    await t.test("detailed statements keep every exact ledger line, metadata, reversal, date boundary and complete CSV",async()=>{
      const q={partyId:detailCustomer.id,from:"2095-01-01",to:"2095-01-31"};
      const basic=await reports.run("customer-ledger",q),detail=await reports.run("customer-ledger",{...q,view:"detailed"});
      assert.equal(detail.total,12); assert.equal(detail.rows[0].balance,"0.10");assert.equal(detail.rows.at(-1)!.balance,"1.33");
      for(let i=0;i<basic.rows.length;i++)for(const key of ["account","dateUTC","entry","description","debit","credit","balance"])assert.equal(detail.rows[i][key],basic.rows[i][key]);
      const ticketRows=detail.rows.filter(r=>r.ticketNumber===ticketA.ticketNumber);assert.equal(ticketRows.length,2);
      assert.ok(ticketRows.every(r=>r.pnr===pnr.pnr&&r.airline===airline.name&&r.travelDateUTC==="2095-02-01"&&r.sector==="SYN-A/SYN-B"));
      assert.equal(detail.rows.find(r=>r.ticketNumber===ticketB.ticketNumber)!.travelDateUTC,"Not recorded");
      assert.equal(detail.rows.find(r=>r.reference===stay.bookingNumber)!.travelDateUTC,"2095-02-02");
      assert.equal(detail.rows.find(r=>r.reference===trip.bookingNumber)!.sector,"Synthetic route");
      assert.equal(detail.rows.find(r=>r.reference===pack.bookingNumber)!.travelDateUTC,"2095-02-05");
      assert.equal(detail.rows.find(r=>r.reference===visa.invoiceNumber)!.travelDateUTC,"Not recorded");
      assert.ok(detail.rows.some(r=>r.reference==="Source unavailable"));assert.ok(detail.rows.some(r=>r.source==="accounts"&&r.travelDateUTC==="Not recorded"));
      assert.deepEqual((await reports.run("customer-ledger",{...q,view:"detailed",page:"2",pageSize:"3"})).rows,detail.rows.slice(3,6));
      await exported("customer-ledger",{...q,view:"detailed"},detail.total);
      const supplier=await reports.run("supplier-ledger",{...q,partyId:detailSupplier.id,view:"detailed"});assert.equal(supplier.rows[1].ticketNumber,ticketA.ticketNumber);assert.equal(supplier.rows.at(-1)!.balance,"-0.15");
      const accountBasic=await reports.run("account-ledger",{accountId:ar.id,from:q.from,to:q.to});
      const accountDetail=await reports.run("account-ledger",{accountId:ar.id,from:q.from,to:q.to,view:"detailed"});
      assert.deepEqual(accountDetail.rows.map(r=>r.balance),accountBasic.rows.map(r=>r.balance));
      await assert.rejects(reports.run("customer-ledger",{...q,view:"unknown"}),{status:400});
      assert.doesNotMatch(JSON.stringify(detail),/passport|requestHash|supplierCost|unitCost/);
    });
    await t.test("section summaries reconcile all lines with distinct vouchers and preserve complete filtered exports",async()=>{
      const query={partyId:summaryCustomer.id,from:"2096-01-01",to:"2096-01-31",view:"summary"};
      const summary=await reports.run("customer-ledger",query),basic=await reports.run("customer-ledger",{...query,view:"basic"});
      assert.equal(summary.total,5);assert.equal(summary.rows[0].section,"Opening");assert.equal(summary.rows[0].balance,"1.10");
      assert.equal(summary.rows.at(-1)!.section,"Closing");assert.equal(summary.rows.at(-1)!.balance,"1.50");
      assert.equal(summary.rows.at(-1)!.balance,basic.rows.at(-1)!.balance);
      const sale=summary.rows.find(r=>r.section==="ticket"&&r.type==="SALE")!;
      assert.equal(sale.lines,2);assert.equal(sale.vouchers,1);assert.equal(sale.debit,"0.30");assert.equal(sale.net,"0.30");
      assert.equal(summary.rows.find(r=>r.type==="REVERSAL")!.net,"-0.15");
      assert.equal(summary.totals.debit,"0.55");assert.equal(summary.totals.credit,"0.15");assert.equal(summary.totals.count,3);
      assert.equal(summary.rows.slice(1,-1).reduce((n,r)=>n+Number(r.lines),0),4);
      assert.equal(summary.rows[0].vouchers,0);assert.equal(summary.rows.at(-1)!.vouchers,0);
      assert.deepEqual((await reports.run("customer-ledger",{...query,page:"2",pageSize:"2"})).rows,summary.rows.slice(2,4));
      const headers:Record<string,unknown>={};let csv="";
      await controller.run("customer-ledger",{...query,format:"csv",page:"99",pageSize:"1"},{setHeader:(k:string,v:unknown)=>{headers[k]=v;},send:(v:string)=>{csv=v;}} as never);
      assert.equal(csv.split("\r\n").length,6);assert.match(csv,/'-0.15/);assert.match(csv,/"vouchers"/);assert.match(csv,/"Closing"/);assert.equal(headers["Content-Type"],"text/csv");
      const supplier=await reports.run("supplier-ledger",{partyId:detailSupplier.id,from:"2095-01-01",to:"2095-01-31",view:"summary"});assert.equal(supplier.rows.at(-1)!.balance,"-0.15");assert.equal(supplier.totals.count,1);
      const account=await reports.run("account-ledger",{accountId:ar.id,from:query.from,to:query.to,view:"summary"});assert.equal(account.totals.debit,"999.55");assert.equal(new Prisma.Decimal(String(account.rows.at(-1)!.balance)).minus(String(account.rows[0].balance)).toFixed(2),"999.40");
      const empty=await reports.run("customer-ledger",{...query,from:"2096-03-01",to:"2096-03-31"});assert.equal(empty.total,2);assert.equal(empty.totals.count,0);assert.equal(empty.totals.debit,"0.00");assert.equal(empty.rows[0].balance,empty.rows[1].balance);
      assert.match(summary.dateBasis!,/section-order balances/);
    });
    assert.deepEqual(await snapshot(), before, "all five report and export paths must leave fixture records unchanged");
  } finally { await db.$disconnect(); }
});
