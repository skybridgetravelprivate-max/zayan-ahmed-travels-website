"use client";
import {StudioQueryView} from "./StudioQueryView";
import {useStudioBuilders} from "./useStudioBuilders";
import { htmlPatterns } from "@/lib/html-patterns.cjs";
import { quotationCurrencies } from "../../../backend/packages/config/foreign-pricing.cjs";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ticketGds } from "../../../backend/packages/config/ticket-route-details.cjs";
import { ReferenceInput } from "./ManagementWorkspace";

type Report = { key: string; label: string; group: string };
type Result = { rows: Record<string, unknown>[]; total: number; page: number; pageSize: number; dateBasis?: string; totals?: {debit:string;credit:string;count:number}; check?: { positionBalanced?: boolean; positionDifference?: string } };
const control = "rounded border border-line bg-white px-3 py-2";
const dated = (key: string) => !["receivables", "receivables-summary"].includes(key);
const cutoff = (key: string) => ["trial-balance", "head-wise-trial-balance", "balance-sheet", "foreign-valuation"].includes(key);
const stayFilters = (key: string) => ["ksa-arrival", "ksa-departure", "makkah-checkin", "makkah-checkout", "madinah-checkin", "madinah-checkout", "occ-makkah", "occ-madinah", "hotel-detail", "hotel-detail-2", "hotel-detail-3", "hotel-full"].includes(key);
const statusFilter = (key: string) => stayFilters(key) || ["approval-booking", "approval-pax"].includes(key);
const cell = (value: unknown) => value === null || value === undefined ? "—" : ["string", "number", "boolean"].includes(typeof value) ? String(value) : "—";

async function read(path: string) {
  const response = await fetch(path, { credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(response.status === 401 ? "Your session expired. Sign in again." : response.status === 403 ? "Global reports require Super Admin access." : "The report could not be loaded. Retry or narrow the filters.");
  return response.json();
}

export function AccountingReports({ initialReport = "", initialAccountId = "", initialPartyId = "", initialView = "basic" }: { initialReport?: string; initialAccountId?: string; initialPartyId?: string; initialView?: string }) {
  const studio=useStudioBuilders();const [presetId,setPresetId]=useState("");
  const [catalog, setCatalog] = useState<Report[]>([]);
  const [selected, setSelected] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [applied, setApplied] = useState<{ key: string; query: string } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const requestVersion = useRef(0);
  const openedAccount = useRef(false);

  function clearReport() {
    requestVersion.current++;
    setResult(null); setApplied(null); setError(""); setLoading(false);
  }

  useEffect(() => {
    let active = true;
    read("/api/v1/reports/catalog").then(data => {
      if (!Array.isArray(data) || data.some(r => !r || typeof r.key !== "string" || !/^[a-z0-9-]+$/.test(r.key) || typeof r.label !== "string" || typeof r.group !== "string")) throw new Error("Report catalogue is unavailable.");
      if (active) { setCatalog(data); setSelected(data.some(r => r.key === initialReport) ? initialReport : data[0]?.key || ""); }
    }).catch(e => { if (active) setError(e instanceof Error ? e.message : "Report catalogue is unavailable."); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [initialReport]);

  const run = useCallback(async (key: string, query: string, page = 1) => {
    const version = ++requestVersion.current;
    setLoading(true); setError(""); setResult(null); setApplied(null);
    try {
      const data = await read(`/api/v1/reports/run/${encodeURIComponent(key)}?${query}&page=${page}&pageSize=50`);
      if (!data || !Array.isArray(data.rows) || data.rows.some((r: unknown) => !r || typeof r !== "object" || Array.isArray(r)) || !Number.isSafeInteger(data.total) || data.total < 0 || data.page !== page || data.pageSize !== 50) throw new Error("The report response could not be verified.");
      if (version !== requestVersion.current) return;
      setResult(data); setApplied({ key, query });
    } catch (e) { if (version === requestVersion.current) setError(e instanceof Error ? e.message : "The report could not be loaded."); }
    finally { if (version === requestVersion.current) setLoading(false); }
  }, []);

  useEffect(() => {
    const field = initialReport === "account-ledger" ? "accountId" : ["customer-ledger", "supplier-ledger"].includes(initialReport) ? "partyId" : "";
    const id = field === "accountId" ? initialAccountId : initialPartyId;
    if (!field || !id || openedAccount.current || !catalog.some(report => report.key === initialReport)) return;
    openedAccount.current = true;
    void run(initialReport, new URLSearchParams({ [field]: id, view: initialView }).toString());
  }, [catalog, initialReport, initialAccountId, initialPartyId, initialView, run]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const chosenFrom = String(form.get("from") || ""), chosenTo = String(form.get("to") || "");
    let queryFrom = chosenFrom, queryTo = chosenTo;
    if (selected === "monthly-profit-loss") {
      if (!/^\d{4}-\d{2}$/.test(chosenFrom) || !/^\d{4}-\d{2}$/.test(chosenTo) || chosenFrom > chosenTo) { setError("Select the first and last report months."); return; }
      queryFrom = chosenFrom + "-01";
      const end = new Date(chosenTo + "-01T00:00:00.000Z"); end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0);
      if (!Number.isFinite(end.getTime())) { setError("Select valid months."); return; }
      queryTo = end.toISOString().slice(0, 10);
    }
    if (!catalog.some(r => r.key === selected)) return;
    if (["customer-invoices", "voucher-activity", "airline-ledger", "upcoming-flights", "nearby-transport", "period-trial-balance", "daily-cash-flow", "daily-bank-flow"].includes(selected) && (!chosenFrom || !chosenTo)) { setError("Select both start and end dates for this report."); return; }
    if (selected === "balance-sheet" && !chosenTo) { setError("Select a balance sheet cutoff date."); return; }
    if (dated(selected) && !cutoff(selected) && chosenFrom && chosenTo && chosenFrom > chosenTo) { setError("Start date must not follow end date."); return; }
    const query = new URLSearchParams();
    if (stayFilters(selected)) for (const field of ["hotelId", "customerId"] as const) { const value = String(form.get(field) || ""); if (value) query.set(field, value); }
    if (statusFilter(selected)) { const status = String(form.get("status") || "").trim(); if (status) query.set("status", status); }
    if (selected === "head-wise-trial-balance") {
      const headId = String(form.get("headId") || "");
      if (!headId || !chosenTo) { setError("Select an account head and end date."); return; }
      query.set("headId", headId);
    }
    if (["account-ledger", "customer-ledger", "supplier-ledger", "customer-invoices", "foreign-account-ledger", "foreign-customer-ledger", "foreign-supplier-ledger", "foreign-valuation"].includes(selected)) {
      const field = selected.endsWith("account-ledger") || selected === "foreign-valuation" ? "accountId" : "partyId";
      const accountId = String(form.get(field) || "");
      if (!accountId) { setError("Select a ledger account."); return; }
      query.set(field, accountId);
    }
    if (["account-ledger","customer-ledger","supplier-ledger"].includes(selected)) query.set("view",String(form.get("view") || "basic"));
    if (selected.startsWith("foreign-")) { query.set("currency", String(form.get("currency") || "")); if ((!cutoff(selected) && !chosenFrom) || !chosenTo) { setError("Select the required foreign report dates."); return; } }
    if (selected === "foreign-valuation") { query.set("closingRoe", String(form.get("closingRoe") || "")); query.set("conversion", String(form.get("conversion") || "")); }
    if (selected === "consultant-activity") { const consultantId = String(form.get("consultantId") || ""); if (consultantId) query.set("consultantId", consultantId); if (!chosenFrom || !chosenTo) { setError("Select both consultant activity dates."); return; } }
    if (selected === "gds-tickets") { const gds = String(form.get("gds") || ""); if (gds) query.set("gds", gds); if (!chosenFrom || !chosenTo) { setError("Select both ticket sale dates."); return; } }
    if (selected === "recovery") { const partyId = String(form.get("partyId") || ""); if (partyId) query.set("partyId", partyId); if (!chosenFrom || !chosenTo) { setError("Select the invoice sale period and recovery cutoff."); return; } }
    if (dated(selected)) { if (chosenFrom && !cutoff(selected)) query.set("from", queryFrom); if (chosenTo) query.set("to", queryTo); }
    setFrom(chosenFrom); setTo(chosenTo);
    void run(selected, query.toString());
  }

  const nativeColumns=result?[...new Set(result.rows.flatMap(row=>Object.keys(row)))]:[];const preset=studio.config.reports.find(p=>p.id===presetId&&p.report===selected);const chosen=preset?.columns.filter(key=>nativeColumns.includes(key))??[];const columns=chosen.length?chosen:nativeColumns;
  const activeReport = catalog.find(r => r.key === applied?.key);
  return <section className="space-y-4">
    <header><h1>Reports</h1><p className="text-muted">Posted accounting and service reports across all branches. Super Admin access only.</p></header>
    {studio.config.reports.length>0&&<label className="grid gap-1">Saved report view<select aria-label="Saved report view" className={control} value={presetId} onChange={e=>{const view=studio.config.reports.find(p=>p.id===e.target.value);setPresetId(e.target.value);clearReport();if(view){setSelected(view.report);setFrom("");setTo("");}}}><option value="">Native report</option>{studio.config.reports.filter(p=>catalog.some(r=>r.key===p.report)).map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select><span className="text-sm text-muted">Display columns only; CSV/PDF exports and totals keep the original report contract.</span></label>}
    {preset&&(preset.query||preset.chart)&&applied?.key===preset.report&&<StudioQueryView key={preset.id+applied.query} id={preset.id} query={applied.query}/>}
    <form onSubmit={submit} onChange={clearReport} onInvalidCapture={clearReport} className="flex flex-wrap items-end gap-3 rounded border border-line bg-white p-4">
      <label className="grid gap-1">Report<select className={control} value={selected} onChange={e => { setPresetId(""); setSelected(e.target.value); setFrom(""); setTo(""); }} disabled={loading || !catalog.length}>{[...new Set(catalog.map(r => r.group))].map(group => <optgroup key={group} label={group}>{catalog.filter(r => r.group === group).map(r => <option key={r.key} value={r.key}>{r.label}</option>)}</optgroup>)}</select></label>
      {(selected.endsWith("account-ledger") || selected === "foreign-valuation") && <ReferenceInput field={{ name: "accountId", label: selected === "foreign-valuation" ? "Monetary account (asset or liability)" : "Ledger account", reference: "chart-of-accounts", type: "String", required: true, nullable: false }} value={initialAccountId} disabled={loading} />}
      {["account-ledger","customer-ledger","supplier-ledger"].includes(selected) && <label>Statement view<select aria-label="Statement view" name="view" defaultValue={initialView} className={control}><option value="basic">Basic ledger</option><option value="detailed">Detailed travel statement</option><option value="summary">Section summaries</option></select></label>}
      {selected.startsWith("foreign-") && <label>Currency<select name="currency" className={control} required>{quotationCurrencies.filter(code => code !== "PKR").map(code => <option key={code} value={code}>{code}</option>)}</select></label>}
      {selected === "foreign-valuation" && <><label className="grid gap-1">Closing ROE<input name="closingRoe" className={control} type="text" inputMode="decimal" maxLength={18} pattern="[0-9]{1,9}(\.[0-9]{1,8})?" required /></label><label className="grid gap-1">Conversion<select name="conversion" className={control} required><option value="MULTIPLY">Foreign amount × ROE = PKR</option><option value="DIVIDE">Foreign amount ÷ ROE = PKR</option></select></label></>}
      {stayFilters(selected) && <><ReferenceInput key={`${selected}-hotel`} field={{ name: "hotelId", label: "Hotel (all if blank)", reference: "hotels", type: "String", required: false, nullable: true }} value="" disabled={loading} /><ReferenceInput key={`${selected}-customer`} field={{ name: "customerId", label: "Billing customer (all if blank)", reference: "customers", type: "String", required: false, nullable: true }} value="" disabled={loading} /></>}
      {statusFilter(selected) && <label key={`${selected}-status`}>Record status (all if blank)<input name="status" className={control} maxLength={40} pattern={htmlPatterns.recordStatus} placeholder="For example CONFIRMED" /></label>}
      {selected === "head-wise-trial-balance" && <ReferenceInput field={{ name: "headId", label: "Account head", reference: "chart-of-accounts", type: "String", required: true, nullable: false }} value="" disabled={loading} />}
      {["customer-ledger", "supplier-ledger", "customer-invoices", "foreign-customer-ledger", "foreign-supplier-ledger"].includes(selected) && <ReferenceInput key={selected} field={{ name: "partyId", label: selected.endsWith("supplier-ledger") ? "Ledger supplier" : selected === "customer-invoices" ? "Customer" : "Ledger customer", reference: selected.endsWith("supplier-ledger") ? "suppliers" : "customers", type: "String", required: true, nullable: false }} value={["customer-ledger","supplier-ledger"].includes(selected) ? initialPartyId : ""} disabled={loading} />}
      {selected === "consultant-activity" && <ReferenceInput field={{ name: "consultantId", label: "Consultant (all assigned if blank)", reference: "consultants", type: "String", required: false, nullable: true }} value="" disabled={loading} />}
      {selected === "gds-tickets" && <label>GDS<select name="gds" className={control}><option value="">All recorded and unknown providers</option><option value="NOT_RECORDED">Not recorded</option>{ticketGds.map(value => <option key={value} value={value}>{value}</option>)}</select></label>}
      {selected === "recovery" && <ReferenceInput field={{ name: "partyId", label: "Customer (all if blank)", reference: "customers", type: "String", required: false, nullable: true }} value="" disabled={loading} />}
      {dated(selected) && <>{!cutoff(selected) && <label className="grid gap-1">From<input name="from" type={selected === "monthly-profit-loss" ? "month" : "date"} className={control} value={from} onChange={e => setFrom(e.target.value)} /></label>}<label className="grid gap-1">{selected === "trial-balance" ? "As of (UTC midnight)" : selected === "head-wise-trial-balance" ? "Through date (UTC)" : "To"}<input name="to" type={selected === "monthly-profit-loss" ? "month" : "date"} className={control} value={to} onChange={e => setTo(e.target.value)} /></label></>}
      <button className={control} disabled={loading || !selected}>Run report</button>
    </form>
    {["foreign-cash-flow", "foreign-bank-flow", "foreign-valuation"].includes(selected) && <p>Quoted ledger amounts only; unquoted PKR entries are excluded and counted. Account-master opening amounts are excluded. This does not verify physical cash or a bank statement. Valuation uses your entered rate, shows debit-minus-credit differences for review and does not post a revaluation journal.</p>}
    {!dated(selected) && <p>Receivables show the current outstanding position; date filters do not apply.</p>}
    {error && <p role="alert">{error}</p>}
    {loading && <p role="status">Loading report…</p>}
    {result && applied && applied.key === selected && <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2>{activeReport?.label || "Report"}</h2><a className={`${control} underline`} href={`/api/v1/reports/run/${encodeURIComponent(applied.key)}?${applied.query}&format=csv`}>Export CSV</a></div>
      {applied.key === "customer-invoices" && <a className={`${control} inline-block underline`} target="_blank" rel="noreferrer" href={`/api/v1/reports/run/customer-invoices?${applied.query}&format=pdf`}>Open combined PDF</a>}
      {applied.key !== "customer-invoices" && <p><a className={`${control} inline-block underline`} target="_blank" rel="noreferrer" href={`/api/v1/reports/run/${encodeURIComponent(applied.key)}?${applied.query}&format=pdf`}>Open internal report PDF</a> <span className="text-muted">Includes all matching rows, up to 250. May contain confidential accounting values.</span></p>}
      <p>{result.total} rows · Page {result.page} of {Math.max(1, Math.ceil(result.total / result.pageSize))}. Values use the report&apos;s existing accounting basis.</p>
      {typeof result.dateBasis === "string" && <p>{result.dateBasis}</p>}
      {new URLSearchParams(applied.query).get("view") === "summary" && result.totals && /^-?\d+\.\d{2}$/.test(result.totals.debit) && /^-?\d+\.\d{2}$/.test(result.totals.credit) && Number.isSafeInteger(result.totals.count) && <p role="status">Period totals: debit {result.totals.debit} · credit {result.totals.credit} · {result.totals.count} distinct vouchers. Opening and closing balances are excluded from these movement totals.</p>}
      {result.check?.positionBalanced === false && <p role="alert">The posted ledger does not reconcile. Difference: {result.check.positionDifference}. Review the underlying journals before using this balance sheet.</p>}
      {!result.rows.length ? <p>No records match this report.</p> : <div className="relative overflow-x-auto rounded border border-line bg-white"><table className="w-full text-left text-sm"><caption className="sr-only">{activeReport?.label || "Report results"}</caption><thead><tr>{columns.map(key => <th className="border-b border-line p-3" key={key}>{key.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ")}</th>)}</tr></thead><tbody>{result.rows.map((row, index) => <tr key={index}>{columns.map(key => <td className="border-b border-line p-3" key={key}>{cell(row[key])}</td>)}</tr>)}</tbody></table></div>}
      <nav aria-label="Report pagination" className="flex gap-3"><button className={control} disabled={loading || result.page <= 1} onClick={() => void run(applied.key, applied.query, result.page - 1)}>Previous</button><button className={control} disabled={loading || result.page * result.pageSize >= result.total} onClick={() => void run(applied.key, applied.query, result.page + 1)}>Next</button></nav>
    </div>}
  </section>;
}
