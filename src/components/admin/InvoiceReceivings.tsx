"use client";
import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { receiptBalance, receiptConfirmation, type ReceiptSource, type ReceiptBalance } from "@/lib/invoice-receivings";
import { receiptRetryKey, savedReceiptRetryKey, clearReceiptRetry } from "@/lib/receipt-retry";
import { canonicalMoney } from "@/lib/staff-management";
import { moneyCents, formatMoneyCents } from "@/lib/accounting-money";

const control = "w-full rounded border border-line bg-white px-3 py-2";
const button = "rounded border border-line bg-white px-4 py-2 disabled:opacity-50";
export function InvoiceReceivings({ source, sourceId, reference, username, onSaved, onClose }: { source: ReceiptSource; sourceId: string; reference: string; username: string; onSaved?: () => void; onClose?: () => void }) {
  const [balance, setBalance] = useState<ReceiptBalance | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [amount, setAmount] = useState(""), [saved, setSaved] = useState<ReturnType<typeof receiptConfirmation> | null>(null);
  const pending = useRef(false);
  async function run(work: () => Promise<void>) {
    if (pending.current) return; pending.current = true; setBusy(true); setError("");
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : "Receivings are unavailable."); }
    finally { pending.current = false; setBusy(false); }
  }
  async function load() {
    await run(async () => {
      setBalance(null);
      const r = await fetch(`/api/v1/finance/receipt-sources/${source}/${encodeURIComponent(sourceId)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(r.status === 403 ? "Global finance permission is required to record receivings." : "Current invoice balance is unavailable. Reload before recording a receipt.");
      setBalance(receiptBalance(await r.json(), source, sourceId));
    });
  }
  function confirmed(raw: unknown, expected?: { amount: string; method: string }) {
    const receipt = receiptConfirmation(raw, source, sourceId, expected);
    setSaved(receipt); clearReceiptRetry(localStorage, username); onSaved?.();
  }
  async function recover() {
    await run(async () => {
      const key = savedReceiptRetryKey(localStorage, username);
      if (!key) throw new Error("No pending receipt is saved in this browser.");
      const r = await fetch(`/api/v1/finance/receipts/submission/${encodeURIComponent(key)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error("Receipt remains unconfirmed. Preserve and retry its original details.");
      confirmed(await r.json());
    });
  }
  let remaining = "", valid = false;
  try { if (balance && amount) { const cents = moneyCents(canonicalMoney(amount)); valid = balance.canReceive && cents > BigInt(0) && cents <= moneyCents(balance.outstanding); if (valid) remaining = formatMoneyCents(moneyCents(balance.outstanding) - cents); } } catch { /* Render an unavailable preview for an incomplete amount. */ }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!valid || saved || !balance) return;
    const form = new FormData(event.currentTarget); if (form.get("review") !== "yes") return;
    await run(async () => {
      const payload = { [source]: sourceId, amount: canonicalMoney(amount), method: String(form.get("method")), notes: String(form.get("notes") || "") };
      const key = await receiptRetryKey(localStorage, username, payload);
      const r = await fetch("/api/v1/finance/receipts", { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error("Receipt was not confirmed. Check saved submission and receipt history before retrying the original details.");
      confirmed(await r.json(), payload);
    });
  }
  return <section aria-label={`Receivings for ${reference}`} className="space-y-3 rounded border border-line bg-white p-4">
    <h2>Receivings — {reference}</h2>
    <p>The invoice is already saved. Recording a receipt is a separate posting against this invoice. Amounts here are PKR; use foreign customer receipts for native-currency allocations and exchange differences.</p>
    {error && <p role="alert">{error}</p>}
    {!saved && <div className="flex flex-wrap gap-3"><button type="button" className={button} disabled={busy} onClick={() => void load()}>{balance ? "Reload invoice balance" : "Add receivings"}</button><button type="button" className={button} disabled={busy} onClick={() => void recover()}>Check saved receipt submission</button></div>}
    {saved ? <div><p role="status">Receipt {saved.receiptNo} confirmed: PKR {saved.amount}, {saved.method}. Review this receipt before another payment.</p><Link className="underline" href={`/admin/manage/receipts?record=${encodeURIComponent(saved.id)}`}>Review saved receipt</Link><a className="ml-3 underline" target="_blank" rel="noreferrer" href={`/api/v1/pdf/receipt/${encodeURIComponent(saved.id)}?mode=INCLUDED`}>Receipt PDF</a></div> : balance && <>
      <dl className="grid gap-3 sm:grid-cols-3"><div><dt>Invoice total (PKR)</dt><dd>{balance.total}</dd></div><div><dt>Already received (PKR)</dt><dd>{balance.paid}</dd></div><div><dt>Outstanding (PKR)</dt><dd>{balance.outstanding}</dd></div></dl>
      {!balance.canReceive ? <p>This invoice is settled, closed or requires accounting review. No receipt can be recorded here.</p> : <form onSubmit={submit}><fieldset className="grid gap-3 sm:grid-cols-2" disabled={busy}><legend className="sr-only">Receipt details</legend><label>Received amount (PKR)<input name="amount" className={control} inputMode="decimal" required value={amount} onChange={e => setAmount(e.target.value)} /></label><label>Method<select aria-label="Receipt method" name="method" className={control} required><option value="">Select method</option><option value="CASH">Cash</option><option value="BANK">Bank</option></select></label><label>Receipt description<input name="notes" className={control} maxLength={4000} /></label><p>Remaining after this receipt (PKR): {valid ? remaining : "—"}</p><label><input type="checkbox" name="review" value="yes" required /> I reviewed this invoice, received amount and method.</label><button type="submit" className={button} disabled={!valid}>Record invoice receipt</button></fieldset></form>}
    </>}
    {onClose && <button type="button" className={button} disabled={busy} onClick={onClose}>Close receipt form</button>}
  </section>;
}
