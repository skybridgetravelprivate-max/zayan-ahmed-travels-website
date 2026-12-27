"use strict";
// CI-only synthetic API. No database connection or production authentication is used.
const http = require("node:http"), fs = require("node:fs"), path = require("node:path"), { spawn } = require("node:child_process");
if (process.env.CI !== "true") throw new Error("This fixture runs only in isolated CI");
const artifact = path.resolve(".next/browser-review");
const manifest = JSON.parse(fs.readFileSync(path.join(artifact, "review-build.json"), "utf8"));
if (manifest.kind !== "FRONTEND_ONLY_SYNTHETIC_API" || manifest.sourceHead !== process.env.REVIEW_SOURCE_SHA) throw new Error("Unexpected browser build source");
const receipts = new Map(), paid = new Map(); let commits = 0;
function json(res, code, value) { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(value)); }
async function body(req) { let text = ""; for await (const chunk of req) { text += chunk; if (text.length > 10000) throw Error("Oversize fixture request"); } return JSON.parse(text || "{}"); }
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost:3083");
    if (url.pathname === "/__synthetic/admin") { res.writeHead(302, { Location: "/admin/invoices", "Set-Cookie": "access_token=synthetic_admin; HttpOnly; SameSite=Strict; Path=/" }); res.end(); return; }
    if (url.pathname === "/__synthetic/evidence") { json(res, 200, { fixtureOnly: true, source: manifest.sourceHead, commits, receipts: receipts.size }); return; }
    if (url.pathname.startsWith("/api/")) {
      if (!/(?:^|;\s*)access_token=synthetic_admin(?:;|$)/.test(req.headers.cookie || "")) { json(res, 401, {}); return; }
      if (url.pathname === "/api/auth/me") { json(res, 200, { username: "synthetic-receivings", fullName: "Synthetic Receivings", roleNames: ["Super Admin"], isSuperAdmin: true, permissions: [] }); return; }
      if (url.pathname === "/api/v1/management/modules") { json(res, 200, []); return; }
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
