"use client";
import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { quotationCurrencies } from "../../../backend/packages/config/foreign-pricing.cjs";
import { foreignPartialAllocationPricing } from "../../../backend/packages/config/foreign-partial-allocation.cjs";
import { verifiedSupplierPartial, verifiedSupplierPartialCandidates, type SupplierPartialCandidates, type SavedSupplierPartial } from "@/lib/supplier-foreign-partial";
import { receiptRetryKey, savedReceiptRetryKey, clearReceiptRetry } from "@/lib/receipt-retry";
import { ReferenceInput } from "./ManagementWorkspace";
import { RecordedFinanceHistory } from "./RecordedFinanceHistory";

const endpoint = "/api/v1/finance/supplier-foreign-partials";
const control = "w-full rounded border border-line bg-white px-3 py-2", button = "rounded border border-line bg-white px-4 py-2 disabled:opacity-50";
const field = (name: string, label: string, reference: string) => ({ name, label, reference, required: true, nullable: false, type: "String" });
type Selection = SupplierPartialCandidates & { supplierId: string; branchId: string };

export function SupplierForeignPartialForm({ username }: { username: string }) {
  const [selection, setSelection] = useState<Selection | null>(null), [lineId, setLineId] = useState(""), [nativeAmount, setNativeAmount] = useState(""), [roe, setRoe] = useState("");
  const [saved, setSaved] = useState<SavedSupplierPartial | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [reviewed, setReviewed] = useState(false);
  const pending = useRef(false), scope = `supplier-foreign-partial:${username}`;
  const chosen = selection?.rows.find(r => r.lineId === lineId);
  let calculation: ReturnType<typeof foreignPartialAllocationPricing> | null = null, calculationError = "";
  if (chosen && nativeAmount && roe) try {
    calculation = foreignPartialAllocationPricing({ quotation: chosen.quotation, allocatedNativeAmount: chosen.allocatedNativeAmount, allocatedBookedPKR: chosen.allocatedBookedPKR, nativeAmount, roe, direction: "PAYMENT" });
    if (calculation.after.baseAmount === "0.00") { calculation = null; calculationError = "Enter a larger first native payment so its original booked value reaches one PKR cent."; }
  } catch (e) { calculationError = e instanceof Error ? e.message : "Review the exact native amount and rate."; }
  const difference = !!calculation && (calculation.gainPKR !== "0.00" || calculation.lossPKR !== "0.00");
  async function run(work: () => Promise<void>) {
    if (pending.current) return; pending.current = true; setBusy(true); setError("");
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : "Partial supplier payment unavailable."); }
    finally { pending.current = false; setBusy(false); }
  }
  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const data = new FormData(event.currentTarget);
    const supplierId = String(data.get("supplierId") || ""), branchId = String(data.get("branchId") || ""), currency = String(data.get("currency") || "");
    await run(async () => {
      const r = await fetch(endpoint + "/candidates?" + new URLSearchParams({ supplierId, branchId, currency }), { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(65000) });
      if (!r.ok) throw new Error("Supplier balances require review. Check the branch and unallocated payments or credits.");
      setSelection({ ...verifiedSupplierPartialCandidates(await r.json(), currency), supplierId, branchId }); setLineId(""); setNativeAmount(""); setRoe(""); setReviewed(false);
    });
  }
  async function recover() {
    await run(async () => {
      const key = savedReceiptRetryKey(localStorage, scope); if (!key) throw new Error("No pending partial payment in this browser.");
      const r = await fetch(endpoint + "/submission/" + encodeURIComponent(key), { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(65000) });
      if (!r.ok) throw new Error("Payment is not confirmed yet. Preserve and retry the original request; do not start a second payment.");
      setSaved(verifiedSupplierPartial(await r.json())); clearReceiptRetry(localStorage, scope);
    });
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!selection || !chosen || !calculation || !reviewed || saved) return;
    const data = new FormData(event.currentTarget), p = calculation;
    await run(async () => {
      const payload = { supplierId: selection.supplierId, branchId: selection.branchId, lineId: chosen.lineId, reviewToken: chosen.reviewToken, date: String(data.get("date") || ""), nativeAmount: p.nativeAmount, roe: p.cashQuotation.roe, method: String(data.get("method") || ""), ...(difference ? { fxAccountId: String(data.get("fxAccountId") || "") } : {}), reviewed: true };
      const key = await receiptRetryKey(localStorage, scope, payload);
      const r = await fetch(endpoint, { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(65000) });
      if (!r.ok) {
        const failure = await r.json().catch(() => null) as { code?: string } | null;
        if (failure?.code === "SUPPLIER_PARTIAL_NOT_POSTED") { clearReceiptRetry(localStorage, scope); throw new Error("Payment was rejected without posting. Reload the payable and review the remaining amount, date and difference ledger."); }
        throw new Error("Payment is unconfirmed. Check saved submission before another attempt.");
      }
      const confirmed = verifiedSupplierPartial(await r.json());
      if (confirmed.lineId !== payload.lineId || confirmed.supplierId !== payload.supplierId || confirmed.branchId !== payload.branchId || confirmed.date.slice(0, 10) !== payload.date || confirmed.method !== payload.method || JSON.stringify(confirmed.calculation) !== JSON.stringify(p)) throw new Error("Confirmation does not match the original request. Preserve its retry key and review payment history.");
      setSaved(confirmed); clearReceiptRetry(localStorage, scope);
    });
  }
  return <section className="space-y-5"><h1>Partial foreign supplier payment</h1>
    <p>Record PKR cash or bank money already paid against part of one original foreign payable. Original prices stay unchanged. <Link href="/admin/supplier-foreign-settlements" className="underline">Settle complete original balances</Link>.</p>
    {error && <p role="alert">{error}</p>}
    <button className={button} disabled={busy} onClick={() => void recover()}>Check saved submission</button>
    {saved ? <section className="space-y-3 rounded border border-line p-4"><p role="status">{saved.settlementNumber} · {saved.supplier} · {saved.paymentNo}</p><p>{saved.reference}: paid {saved.currency} {saved.nativeAmount}; actual PKR {saved.paidPKR}; original booked value PKR {saved.bookedPKR}. Exchange gain {saved.gainPKR}; loss {saved.lossPKR}.</p><p>Remaining after this payment: {saved.currency} {saved.remainingNativeAmount}; booked PKR {saved.remainingBookedPKR}.</p><a className="underline" href={`/api/v1/pdf/supplier-foreign-partial/${encodeURIComponent(saved.id)}`} target="_blank" rel="noopener noreferrer">Print payment record</a><button className={button} onClick={() => { setSaved(null); setSelection(null); setLineId(""); setNativeAmount(""); setRoe(""); setReviewed(false); }}>New payment</button></section> : <>
      <form onSubmit={load} onChange={() => { setSelection(null); setReviewed(false); }}><fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><legend>Original supplier payables</legend>
        <ReferenceInput field={field("supplierId", "Supplier", "suppliers")} value="" disabled={busy} /><ReferenceInput field={field("branchId", "Branch", "branches")} value="" disabled={busy} />
        <label>Original currency<select name="currency" className={control}>{quotationCurrencies.filter(c => c !== "PKR").map(c => <option key={c}>{c}</option>)}</select></label><button className={button}>Load payables</button>
      </fieldset></form>
      {selection && <form onSubmit={submit} onChange={event => { const changed = event.nativeEvent.target; if (!(changed instanceof HTMLInputElement) || changed.name !== "reviewed") setReviewed(false); }}><fieldset disabled={busy} className="space-y-4"><legend>{selection.supplier} · {selection.branch}</legend>
        {selection.excluded > 0 && <p>{selection.excluded} balances are closed or require separate review.</p>}
        <div className="max-w-full overflow-x-auto"><table><thead><tr><th>Select</th><th>Invoice</th><th>Original native</th><th>Remaining native</th><th>Remaining booked PKR</th></tr></thead><tbody>{selection.rows.map((r, i) => <tr key={r.lineId}><td><input type="radio" name="line" required aria-label={`Select payable ${i + 1}`} checked={lineId === r.lineId} onChange={() => { setLineId(r.lineId); setNativeAmount(""); setRoe(""); }} /></td><td>{r.reference}</td><td>{selection.currency} {r.quotation.amount}</td><td>{r.remainingNativeAmount}</td><td>{r.remainingBookedPKR}</td></tr>)}</tbody></table></div>
        {chosen && <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <label>Native amount paid ({selection.currency})<input className={control} required inputMode="decimal" maxLength={20} pattern="[0-9]{1,16}(\.[0-9]{1,2})?" value={nativeAmount} onChange={e => setNativeAmount(e.target.value)} /></label>
          <label>Agreed PKR per {selection.currency}<input className={control} required inputMode="decimal" maxLength={18} pattern="[0-9]{1,9}(\.[0-9]{1,8})?" value={roe} onChange={e => setRoe(e.target.value)} /></label>
          <label>Payment date (UTC)<input className={control} name="date" type="date" required min={chosen.date.slice(0, 10)} /></label>
          <label>Payment method<select className={control} name="method" defaultValue="" required><option value="">Select</option><option>CASH</option><option>BANK</option></select></label>
        </div>}
        {calculationError && <p role="alert">{calculationError}</p>}
        {calculation && <p aria-live="polite">Actual paid PKR {calculation.actualPKR} · Booked payable cleared {calculation.bookedPKR} · Gain {calculation.gainPKR} · Loss {calculation.lossPKR} · Remaining {selection.currency} {calculation.remainingNativeAmount} / PKR {calculation.remainingBookedPKR}</p>}
        {difference && <ReferenceInput key={calculation?.gainPKR !== "0.00" ? "gain" : "loss"} field={field("fxAccountId", calculation?.gainPKR !== "0.00" ? "Exchange gain ledger (Revenue)" : "Exchange loss ledger (Expense)", "chart-of-accounts")} value="" disabled={busy} />}
        <label className="flex gap-2"><input name="reviewed" type="checkbox" required checked={reviewed} onChange={e => setReviewed(e.target.checked)} />I paid the displayed PKR amount and reviewed the original payable, remaining native balance and exchange difference.</label>
        <button className={button} disabled={!calculation || !reviewed}>Record partial supplier payment</button>
      </fieldset></form>}
    </>}
    <RecordedFinanceHistory endpoint={endpoint} kind="supplier-partial" disabled={busy} onOpen={id => void run(async () => { const r = await fetch(endpoint + "/" + encodeURIComponent(id), { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(65000) }); if (!r.ok) throw new Error("Saved payment evidence unavailable."); setSaved(verifiedSupplierPartial(await r.json())); })} />
  </section>;
}
