"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ReferenceInput } from "./ManagementWorkspace";
import { quotationCurrencies } from "../../../backend/packages/config/foreign-pricing.cjs";
import { foreignSettlementPricing } from "../../../backend/packages/config/foreign-settlement-pricing.cjs";
import { verifiedForeignCandidates, verifiedForeignSettlement, type ForeignCandidates, type SavedForeignSettlement } from "@/lib/foreign-settlement";
import { receiptRetryKey, savedReceiptRetryKey, clearReceiptRetry } from "@/lib/receipt-retry";
import { moneyCents } from "@/lib/accounting-money";

const control = "w-full rounded border border-line bg-white px-3 py-2";
const button = "rounded border border-line bg-white px-4 py-2 disabled:opacity-50";
const reference = (name: string, label: string, resource: string) => ({ name, label, reference: resource, required: true, nullable: false, type: "String" });
const sourceNames: Record<string, string> = { bookingId: "Package", ticketSaleId: "Ticket", hotelBookingId: "Hotel", transportBookingId: "Transport", serviceInvoiceId: "Invoice" };
type Selection = ForeignCandidates & { customerId: string; branchId: string };
type History = { page: number; total: number; rows: { id: string; settlementNumber: string; date: string; currency: string; nativeAmount: string; receivedPKR: string; customer: { fullName: string } }[] };
async function requestHistory(page: number): Promise<History> {
  const response = await fetch(`/api/v1/finance/foreign-settlements?page=${page}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error("Settlement history is unavailable.");
  const value = await response.json() as History;
  if (!value || !Number.isSafeInteger(value.page) || !Number.isSafeInteger(value.total) || !Array.isArray(value.rows) || value.rows.length > 50 || value.rows.some(row => !/^fs_[a-f0-9]{64}$/.test(row.id) || typeof row.settlementNumber !== "string" || typeof row.customer?.fullName !== "string" || typeof row.nativeAmount !== "string" || typeof row.receivedPKR !== "string" || moneyCents(row.nativeAmount) <= BigInt(0) || moneyCents(row.receivedPKR) <= BigInt(0))) throw new Error("Settlement history could not be verified.");
  return value;
}

export function ForeignSettlementForm({ username }: { username: string }) {
  const [revision, setRevision] = useState(0);
  return <Settlement key={revision} username={username} onNew={() => setRevision(value => value + 1)} />;
}
function Settlement({ username, onNew }: { username: string; onNew: () => void }) {
  const [selection, setSelection] = useState<Selection | null>(null), [chosen, setChosen] = useState<string[]>([]), [roe, setRoe] = useState("");
  const [saved, setSaved] = useState<SavedForeignSettlement | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [history, setHistory] = useState<History | null>(null);
  const posting = useRef(false), scope = `foreign-settlement:${username}`;
  const picked = selection?.rows.filter(row => chosen.includes(row.lineId)) || [];
  let pricing: ReturnType<typeof foreignSettlementPricing> | null = null;
  try { if (selection && picked.length && picked.length <= 100 && new Set(picked.map(row => row.invoiceKey)).size <= 25) pricing = foreignSettlementPricing({ currency: selection.currency, roe, lines: picked.map(row => ({ lineId: row.lineId, quotation: row.quotation })) }); } catch { /* Incomplete rates stay unpostable. */ }
  const gain = pricing ? moneyCents(pricing.gainPKR) > BigInt(0) : false, loss = pricing ? moneyCents(pricing.lossPKR) > BigInt(0) : false;
  const earliestDate = picked.map(row => row.date.slice(0,10)).sort().at(-1);

  const loadHistory = useCallback(async (page: number) => {
    try { setHistory(await requestHistory(page)); } catch (e) { setError(e instanceof Error ? e.message : "History unavailable."); }
  }, []);
  useEffect(() => { let active = true; void requestHistory(1).then(value => { if (active) setHistory(value); }).catch(error => { if (active) setError(error instanceof Error ? error.message : "History unavailable."); }); return () => { active = false; }; }, []);

  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || posting.current) return;
    const form = new FormData(event.currentTarget), customerId = String(form.get("customerId") || ""), branchId = String(form.get("branchId") || ""), currency = String(form.get("currency") || "");
    setBusy(true); setError("");
    try {
      const query = new URLSearchParams({ customerId, branchId, currency });
      const response = await fetch(`/api/v1/finance/foreign-settlements/candidates?${query}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(65000) });
      if (!response.ok) throw new Error("Original foreign balances could not be loaded. Check the branch, customer and any historical PKR receipts.");
      setSelection({ ...verifiedForeignCandidates(await response.json(), currency), customerId, branchId }); setChosen([]); setRoe("");
    } catch (e) { setError(e instanceof Error ? e.message : "Original balances unavailable."); } finally { setBusy(false); }
  }
  async function open(id?: string) {
    if (busy || posting.current) return; setBusy(true); setError("");
    try {
      const key = id ? null : savedReceiptRetryKey(localStorage, scope);
      if (!id && !key) throw new Error("No pending foreign settlement is saved in this browser.");
      const path = id ? encodeURIComponent(id) : `submission/${encodeURIComponent(key!)}`;
      const response = await fetch(`/api/v1/finance/foreign-settlements/${path}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Settlement is not confirmed or its evidence needs review. Preserve the original details before retrying.");
      setSaved(verifiedForeignSettlement(await response.json()));
      if (!id) clearReceiptRetry(localStorage, scope);
    } catch (e) { setError(e instanceof Error ? e.message : "Settlement recovery unavailable."); } finally { setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || posting.current || saved || !selection || !pricing) return;
    const form = new FormData(event.currentTarget); if (form.get("review") !== "yes") return;
    posting.current = true; setBusy(true); setError("");
    try {
      const payload = { customerId: selection.customerId, branchId: selection.branchId, currency: selection.currency, roe: pricing.roe, date: String(form.get("date") || ""), method: String(form.get("method") || ""), ...(gain || loss ? { fxAccountId: String(form.get("fxAccountId") || "") } : {}), lines: picked.map(row => ({ lineId: row.lineId, reviewToken: row.reviewToken })).sort((a,b) => a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0), reviewed: true };
      const key = await receiptRetryKey(localStorage, scope, payload);
      const response = await fetch("/api/v1/finance/foreign-settlements", { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(65000) });
      if (!response.ok) {
        const failure = await response.json().catch(() => null) as { code?: string } | null;
        if ([400,404].includes(response.status) || failure?.code === "FOREIGN_SETTLEMENT_NOT_POSTED") { clearReceiptRetry(localStorage, scope); throw new Error("The settlement was rejected without posting. Refresh the original balances and review the date, rate and selected gain/loss account."); }
        throw new Error("Settlement is unconfirmed. Check saved submission before starting another payment.");
      }
      setSaved(verifiedForeignSettlement(await response.json())); clearReceiptRetry(localStorage, scope); await loadHistory(1);
    } catch (e) { setError(e instanceof Error ? e.message : "Settlement was not confirmed."); } finally { posting.current = false; setBusy(false); }
  }

  return <section className="space-y-5"><header><h1>Foreign customer settlement</h1><p>Record PKR cash or bank receipts against complete original foreign quotation balances. Choose up to 100 complete balances across 25 invoices for one customer, branch and currency. Enter the agreed settlement ROE and the gain/loss ledger explicitly. This records receipts; it does not transfer money.</p><p>Partial native balances require separate review. Historical PKR receipts cannot be converted into native allocations automatically.</p><p>For supplier payments use <a className="underline" href="/admin/supplier-foreign-settlements">Foreign supplier settlement</a>. For supported complete-invoice refunds use <a className="underline" href="/admin/invoice-foreign-refunds">Foreign invoice refund</a>.</p></header>
    {error && <p role="alert">{error}</p>}
    <button className={button} type="button" disabled={busy} onClick={() => void open()}>Check saved submission</button>
    {saved ? <section className="space-y-3 rounded border border-line p-4"><p role="status">Settlement {saved.settlementNumber} recorded for {saved.customer}.</p><p>{saved.currency} {saved.nativeAmount} settled at ROE {saved.roe}. Recorded {saved.method} receipt PKR {saved.receivedPKR}; original receivable PKR {saved.bookedPKR}; gain PKR {saved.gainPKR}; loss PKR {saved.lossPKR}.</p>{saved.fxAccount && <p>Settlement difference ledger: {saved.fxAccount.code} {saved.fxAccount.name}</p>}<ul>{saved.allocations.map(row => <li key={row.receiptId}>{sourceNames[row.source]} {row.reference}: {saved.currency} {row.nativeAmount}; allocated cash PKR {row.receivedPKR}. <a className="underline" target="_blank" rel="noreferrer" href={`/api/v1/pdf/receipt/${encodeURIComponent(row.receiptId)}?mode=INCLUDED`}>{row.receiptNo}</a></li>)}</ul><button className={button} type="button" disabled={busy} onClick={onNew}>Start another settlement</button></section> : <>
      <form onSubmit={load}><fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><legend>Load original balances</legend><ReferenceInput field={reference("customerId", "Customer", "customers")} value="" disabled={busy} /><ReferenceInput field={reference("branchId", "Branch", "branches")} value="" disabled={busy} /><label>Original quotation currency<select name="currency" className={control} required>{quotationCurrencies.filter(code => code !== "PKR").map(code => <option key={code}>{code}</option>)}</select></label><button className={button}>Load open quoted balances</button></fieldset></form>
      {selection && <form onSubmit={submit}><fieldset disabled={busy} className="space-y-4"><legend>{selection.customer} · {selection.branch} · {selection.currency}</legend>{selection.excluded > 0 && <p>{selection.excluded} balances need accounting review or have unassigned historical PKR receipts.</p>}<p>Showing up to 100 original open balances; select at most 100 across 25 invoices. Select a complete quoted balance rather than entering a partial amount.</p><div className="max-w-full overflow-x-auto"><table><thead><tr><th>Select</th><th>Invoice</th><th>Original date</th><th>Quoted balance</th><th>Original PKR receivable</th></tr></thead><tbody>{selection.rows.map((row,index) => <tr key={row.lineId}><td><input aria-label={`Select ${row.reference} balance ${index + 1}`} type="checkbox" checked={chosen.includes(row.lineId)} disabled={!chosen.includes(row.lineId) && (chosen.length >= 100 || (!picked.some(value => value.invoiceKey === row.invoiceKey) && new Set(picked.map(value => value.invoiceKey)).size >= 25))} onChange={event => setChosen(old => event.target.checked ? [...old,row.lineId] : old.filter(id => id !== row.lineId))} /></td><td>{sourceNames[row.source]} {row.reference}</td><td>{row.date.slice(0,10)}</td><td>{selection.currency} {row.quotation.amount}</td><td>{row.quotation.baseAmount}</td></tr>)}</tbody></table></div>
        <div className="grid gap-3 sm:grid-cols-3"><label>Settlement date (UTC)<input type="date" name="date" min={earliestDate} className={control} required /></label><label>Received method<select name="method" className={control} defaultValue="" required><option value="">Select</option><option>CASH</option><option>BANK</option></select></label><label>Agreed settlement ROE (PKR per {selection.currency})<input className={control} inputMode="decimal" required maxLength={18} value={roe} onChange={event => setRoe(event.target.value)} /></label></div>
        {pricing ? <p>Quoted balance {pricing.currency} {pricing.nativeAmount} · Original receivable PKR {pricing.bookedPKR} · Recorded receipt PKR {pricing.receivedPKR} · Gain PKR {pricing.gainPKR} · Loss PKR {pricing.lossPKR}</p> : <p>Select balances and enter the agreed ROE to review the exact PKR receipt.</p>}
        {(gain || loss) && <ReferenceInput key={gain ? "gain" : "loss"} field={reference("fxAccountId", gain ? "Settlement difference gain ledger (Revenue)" : "Settlement difference loss ledger (Expense)", "chart-of-accounts")} value="" disabled={busy} />}
        <label className="flex gap-2"><input name="review" type="checkbox" value="yes" required />I received the displayed PKR amount and reviewed the original balances, agreed rate, receipt method and gain/loss ledger.</label><button className={button} disabled={!pricing}>Record settlement and receipts</button>
      </fieldset></form>}
    </>}
    {history && <section className="space-y-3"><h2>Recorded settlements</h2><ul>{history.rows.map(row => <li key={row.id}><button type="button" className="underline" disabled={busy} onClick={() => void open(row.id)}>{row.settlementNumber} · {row.customer.fullName} · {row.currency} {row.nativeAmount} · PKR {row.receivedPKR}</button></li>)}</ul><button className={button} disabled={busy || history.page <= 1} onClick={() => void loadHistory(history.page - 1)}>Previous</button><button className={button} disabled={busy || history.page * 50 >= history.total} onClick={() => void loadHistory(history.page + 1)}>Next</button></section>}
  </section>;
}
