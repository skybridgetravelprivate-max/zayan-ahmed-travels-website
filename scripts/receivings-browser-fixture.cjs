"use strict";
// CI-only synthetic API. No database connection or production authentication is used.
const http = require("node:http"), fs = require("node:fs"), path = require("node:path"), { spawn } = require("node:child_process");
if (process.env.CI !== "true") throw new Error("This fixture runs only in isolated CI");
const artifact = path.resolve(".next/browser-review");
const manifest = JSON.parse(fs.readFileSync(path.join(artifact, "review-build.json"), "utf8"));
if (manifest.kind !== "FRONTEND_ONLY_SYNTHETIC_API" || manifest.sourceHead !== process.env.REVIEW_SOURCE_SHA) throw new Error("Unexpected browser build source");
const receipts = new Map(), paid = new Map(); let commits = 0;
const readQueries = [];
const directoryRows = [...Array.from({length:12},(_,i)=>({id:`synthetic-customer-${String(i+1).padStart(2,"0")}`,resource:"customers",name:`Synthetic customer ${String(i+1).padStart(2,"0")}`,code:`SYN-${i+1}`,head:"Customer",headKey:"customers",status:"RECORDED",ledger:"customer-ledger",ledgerId:`synthetic-customer-${String(i+1).padStart(2,"0")}`})),
  {id:"synthetic-supplier",resource:"suppliers",name:"Synthetic supplier",code:"",head:"Supplier",headKey:"suppliers",status:"ACTIVE",ledger:"supplier-ledger",ledgerId:"synthetic-supplier"},
  {id:"synthetic-cash",resource:"cash-accounts",name:"Synthetic unlinked cash",code:"",head:"Cash In Hand",headKey:"cash",status:"ACTIVE",ledger:null,ledgerId:null}];
const voucherRows = [...Array.from({length:28},(_,i)=>({id:`synthetic-cash-voucher-${i+1}`,entryNumber:`CV-SYN-${String(i+1).padStart(2,"0")}`,date:"2035-01-02T00:00:00.000Z",memo:"Synthetic cash history",status:"POSTED",voucherType:"CASH",debit:"10.25",credit:"10.25",difference:"0.00"})),{id:"synthetic-journal-voucher",entryNumber:"JV-SYN-1",date:"2035-01-02T00:00:00.000Z",memo:"Synthetic journal history",status:"POSTED",voucherType:"JOURNAL",debit:"100.25",credit:"100.25",difference:"0.00"}];
function json(res, code, value) { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(value)); }
async function body(req) { let text = ""; for await (const chunk of req) { text += chunk; if (text.length > 10000) throw Error("Oversize fixture request"); } return JSON.parse(text || "{}"); }
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost:3083");
    if (url.pathname === "/__synthetic/admin") { res.writeHead(302, { Location: "/admin/invoices", "Set-Cookie": "access_token=synthetic_admin; HttpOnly; SameSite=Strict; Path=/" }); res.end(); return; }
    if (url.pathname === "/__synthetic/staff") { res.writeHead(302, { Location: "/admin/accounts", "Set-Cookie": "access_token=synthetic_staff; HttpOnly; SameSite=Strict; Path=/" }); res.end(); return; }
    if (url.pathname === "/__synthetic/evidence") { json(res, 200, { fixtureOnly: true, source: manifest.sourceHead, commits, receipts: receipts.size, readQueries }); return; }
    if (url.pathname.startsWith("/api/")) {
      if (!/(?:^|;\s*)access_token=synthetic_(?:admin|staff)(?:;|$)/.test(req.headers.cookie || "")) { json(res, 401, {}); return; }
      const staff = /(?:^|;\s*)access_token=synthetic_staff(?:;|$)/.test(req.headers.cookie || "");
      if (url.pathname === "/api/auth/me") { json(res, 200, { username: staff ? "synthetic-staff" : "synthetic-receivings", fullName: "Synthetic Operator", roleNames: [staff ? "Staff" : "Super Admin"], isSuperAdmin: !staff, permissions: staff ? ["account.view"] : [] }); return; }
      if (url.pathname === "/api/v1/management/modules") { json(res, 200, staff ? [{key:"customers",title:"Customers",group:"Accounts",canCreate:false}] : [{key:"journals",title:"Journals",group:"Accounts",canCreate:true}]); return; }
      if (staff && /^\/api\/v1\/(?:finance|reports)\//.test(url.pathname)) { json(res,403,{});return; }
      if (url.pathname === "/api/v1/finance/account-directory") {
        readQueries.push({kind:"directory",method:req.method,query:Object.fromEntries(url.searchParams)});
        if(req.method!=="GET"){json(res,405,{});return;}
        const q=(url.searchParams.get("q")||"").toLowerCase(),head=url.searchParams.get("head")||"all",page=Number(url.searchParams.get("page")||1),size=Number(url.searchParams.get("pageSize")||25);
        const rows=directoryRows.filter(r=>(head==="all"||r.headKey===head)&&r.name.toLowerCase().includes(q));
        if(url.searchParams.get("direction")==="desc") rows.reverse();
        json(res,200,{heads:[{key:"all",label:"All heads"},{key:"customers",label:"Customer"},{key:"cash",label:"Cash In Hand"}],rows:rows.slice((page-1)*size,page*size),total:rows.length,page,pageSize:size,basis:"Synthetic readonly directory; no balances inferred."});return;
      }
      if (url.pathname === "/api/v1/finance/vouchers/history") {
        readQueries.push({kind:"history",method:req.method,query:Object.fromEntries(url.searchParams)});
        if(req.method!=="GET"){json(res,405,{});return;}
        const type=url.searchParams.get("type")||"ALL",q=(url.searchParams.get("q")||"").toLowerCase(),page=Number(url.searchParams.get("page")||1);
        const rows=voucherRows.filter(r=>(type==="ALL"||r.voucherType===type)&&(r.entryNumber+" "+r.memo).toLowerCase().includes(q));
        json(res,200,{rows:rows.slice((page-1)*25,page*25),total:rows.length,page,pageSize:25,basis:"Synthetic audited voucher register; legacy types are not guessed."});return;
      }
      if (url.pathname === "/api/v1/reports/catalog") { json(res,200,[{key:"customer-ledger",label:"Customer ledger",group:"Accounting"},{key:"supplier-ledger",label:"Supplier ledger",group:"Accounting"},{key:"account-ledger",label:"Account ledger",group:"Accounting"}]);return; }
      if (/^\/api\/v1\/reports\/run\/(customer|supplier|account)-ledger$/.test(url.pathname)) {
        readQueries.push({kind:"ledger",method:req.method,query:Object.fromEntries(url.searchParams)});
        if(url.searchParams.get("view")==="summary") {json(res,200,{rows:[{section:"Opening",type:"",debit:"0.00",credit:"0.00",net:"0.00",vouchers:0,lines:0,balance:"1.10"},{section:"ticket",type:"SALE",debit:"0.30",credit:"0.00",net:"0.30",vouchers:1,lines:2,balance:"1.40"},{section:"Closing",type:"",debit:"0.00",credit:"0.00",net:"0.00",vouchers:0,lines:0,balance:"1.40"}],total:3,page:1,pageSize:50,totals:{debit:"0.30",credit:"0.00",count:1},dateBasis:"Synthetic posted module/type sections; distinct journals, not line rows."});return;}
        const details=url.searchParams.get("view")==="detailed"?{travelDateUTC:"2035-02-01",ticketNumber:"SYN-TICKET-11",pnr:"SYN-PNR-11",airline:"Synthetic airline",sector:"SYN-A/SYN-B"}:{};
        json(res,200,{rows:[{entry:"Opening",debit:"0.00",credit:"0.00",balance:"0.10"},{entry:"Movement",debit:"0.20",credit:"0.00",balance:"0.30",...details},{entry:"Closing",debit:"0.00",credit:"0.00",balance:"0.30"}],total:3,page:1,pageSize:50});return;
      }
      if (url.pathname === "/api/v1/finance/service-vouchers") { json(res, 200, { rows: ["a", "b"].map(s => ({ id: "syn-invoice-" + s, invoiceNumber: "SYN-INV-" + s.toUpperCase(), date: "2026-12-27T00:00:00.000Z", status: "POSTED", net: "0.10", cost: "0.02", paid: paid.get("syn-invoice-" + s) || "0.00", customer: { fullName: "Synthetic Customer" }, supplier: null })), total: 2, page: 1 }); return; }
      const source = /^\/api\/v1\/finance\/receipt-sources\/(serviceInvoiceId)\/(syn-invoice-[ab])$/.exec(url.pathname);
      if (source) { const amount = paid.get(source[2]) || "0.00"; json(res, 200, { source: source[1], sourceId: source[2], currency: "PKR", total: "0.10", paid: amount, outstanding: amount === "0.00" ? "0.10" : "0.08", canReceive: true }); return; }
      if (url.pathname === "/api/v1/finance/receipts" && req.method === "POST") {
        const value = await body(req), key = req.headers["idempotency-key"];
        if (receipts.has(key)) { json(res, 200, receipts.get(key)); return; }
        if (!key || value.serviceInvoiceId !== "syn-invoice-a" || value.amount !== "0.02" || value.method !== "CASH") { json(res, 400, {}); return; }
        receipts.set(key, { id: "request_" + "a".repeat(64), receiptNo: "SYN-REC-1", amount: "0.02", method: "CASH", serviceInvoiceId: value.serviceInvoiceId });
        paid.set(value.serviceInvoiceId, "0.02"); commits++;
        json(res, 503, { error: "Synthetic confirmation lost after save" }); return;
      }
      if (url.pathname.startsWith("/api/v1/finance/receipts/submission/")) { const row = receipts.get(url.pathname.split("/").pop()); json(res, row ? 200 : 404, row || {}); return; }
      if (url.pathname.startsWith("/api/v1/management/")) { json(res, 200, { data: [], total: 0, page: 1 }); return; }
      json(res, 404, { fixtureOnly: true }); return;
    }
    const upstream = http.request({ hostname: "127.0.0.1", port: 3084, path: req.url, method: req.method, headers: req.headers }, incoming => { res.writeHead(incoming.statusCode || 502, incoming.headers); incoming.pipe(res); });
    upstream.on("error", () => { if (!res.headersSent) json(res, 502, { starting: true }); else res.destroy(); }); req.pipe(upstream);
  } catch { json(res, 500, { fixtureOnly: true }); }
});
const env = { ...process.env, API_URL: "http://127.0.0.1:3083", CRM_API_URL: "http://127.0.0.1:3083", PORT: "3084", NEXT_TELEMETRY_DISABLED: "1" };
for (const name of ["DATABASE_URL", "DIRECT_URL", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_URL", "JWT_SECRET", "JWT_REFRESH_SECRET"]) delete env[name];
server.listen(3083, "127.0.0.1");
const child = spawn(process.execPath, [path.join(artifact, "server.js")], { cwd: artifact, env, stdio: "inherit" });
child.on("exit", code => { server.close(); process.exitCode = code || 0; });
process.on("SIGTERM", () => { child.kill(); server.close(() => process.exit(0)); });
