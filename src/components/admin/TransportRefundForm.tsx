"use client";
import { useRef, useState, type FormEvent } from "react";
import { canonicalMoney } from "@/lib/staff-management";
import { moneyCents, formatMoneyCents } from "@/lib/accounting-money";
import { clearReceiptRetry, receiptRetryKey, savedReceiptRetryKey } from "@/lib/receipt-retry";

type Trip = { id: string; bookingNumber: string; paid: string; cost: string; customerFee: string; supplierFee: string };
export function TransportRefundForm({ invoiceId, username, onCancelled, onBusyChange, disabled = false }: { invoiceId: string; username: string; disabled?: boolean; onCancelled: (value: unknown) => void; onBusyChange: (busy: boolean) => void }) {
  const [rows,setRows] = useState<Trip[] | null>(null), [busy,setBusy] = useState(false), [error,setError] = useState("");
  const pending = useRef(false), scope = `transport-refund:${username}:${invoiceId}`;
  const control = "w-full rounded border border-line bg-white px-3 py-2", button = "rounded border border-line bg-white px-4 py-2 disabled:opacity-50";
  function confirmed(value: unknown, key: string) {
    const row = value as { id?: string; cancellation?: { settlement?: { method?: string; lines?: { bookingId?: string; refundAmount?: string }[] } } };
    if (row?.id !== invoiceId || !["CASH","BANK"].includes(row.cancellation?.settlement?.method || "") || !Array.isArray(row.cancellation?.settlement?.lines) || !row.cancellation.settlement.lines.length || row.cancellation.settlement.lines.some(line => typeof line.bookingId !== "string" || typeof line.refundAmount !== "string")) throw new Error("Refund confirmation needs review; preserve its submission.");
    onCancelled(value);
    if (savedReceiptRetryKey(localStorage,scope) === key) clearReceiptRetry(localStorage,scope);
  }
  async function load() {
    if (pending.current || busy || disabled) return; setBusy(true); onBusyChange(true); setError("");
    try {
      const response = await fetch(`/api/v1/workflows/transport-invoices/${encodeURIComponent(invoiceId)}`,{ cache: "no-store",redirect: "error",signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Current trip amounts could not be loaded.");
      const value = await response.json();
      if (value?.id !== invoiceId || !Array.isArray(value.bookings) || !value.bookings.length || value.bookings.length > 25 || value.bookings.some((row: Trip) => !row || typeof row.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(row.id) || typeof row.bookingNumber !== "string" || typeof row.paid !== "string" || typeof row.cost !== "string")) throw new Error("Invoice details could not be verified.");
      if (value.cancellation) { onCancelled(value); return; }
      setRows(value.bookings.map((row: Trip) => ({ id: row.id,bookingNumber: row.bookingNumber,paid: canonicalMoney(row.paid),cost: canonicalMoney(row.cost),customerFee: "0.00",supplierFee: "0.00" })));
    } catch (e) { setError(e instanceof Error ? e.message : "Trip review unavailable."); }
    finally { setBusy(false); onBusyChange(false); }
  }
  async function recover() {
    if (pending.current || busy || disabled) return; setBusy(true); onBusyChange(true); setError("");
    try {
      const key = savedReceiptRetryKey(localStorage,scope); if (!key) throw new Error("No pending refund submission is saved.");
      const response = await fetch(`/api/v1/workflows/transport-invoices/${encodeURIComponent(invoiceId)}/refund-cancellation/submission/${encodeURIComponent(key)}`,{ cache: "no-store",redirect: "error",signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Refund is unconfirmed. Preserve the reviewed amounts and retry the original request.");
      confirmed(await response.json(),key);
    } catch (e) { setError(e instanceof Error ? e.message : "Refund recovery unavailable."); }
    finally { setBusy(false); onBusyChange(false); }
  }
  let total = BigInt(0), valid = !!rows;
  try { for (const row of rows || []) { const paid = moneyCents(row.paid), customerFee = moneyCents(row.customerFee), supplierFee = moneyCents(row.supplierFee); if (customerFee > paid || supplierFee > moneyCents(row.cost)) valid = false; total += paid - customerFee; } } catch { valid = false; }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (pending.current || busy || disabled || !rows || !valid) return;
    const form = new FormData(event.currentTarget); if (form.get("reviewed") !== "yes" || form.get("supplierCreditReviewed") !== "yes") return;
    pending.current = true; setBusy(true); onBusyChange(true); setError("");
    try {
      const payload = { reason: String(form.get("reason") || "").trim(),method: String(form.get("method") || ""),reviewed: true,supplierCreditReviewed: true,lines: rows.map(row => ({ bookingId: row.id,paid: row.paid,cost: row.cost,customerFee: canonicalMoney(row.customerFee),supplierFee: canonicalMoney(row.supplierFee) })) };
      const key = await receiptRetryKey(localStorage,scope,payload);
      const response = await fetch(`/api/v1/workflows/transport-invoices/${encodeURIComponent(invoiceId)}/cancel-and-refund`,{ method: "POST",cache: "no-store",redirect: "error",headers: { "Content-Type": "application/json","Idempotency-Key": key },body: JSON.stringify(payload),signal: AbortSignal.timeout(40000) });
      if ([400,404].includes(response.status)) { if (savedReceiptRetryKey(localStorage,scope) === key) clearReceiptRetry(localStorage,scope); throw new Error("Refund rejected without changes. Review trips, fee limits, receipt reviews and the active payout account."); }
      if (response.status === 409) { const rejected = await response.json().catch(() => null); if (rejected?.code === "TRANSPORT_REFUND_REVIEW_CHANGED") { if (savedReceiptRetryKey(localStorage,scope) === key) clearReceiptRetry(localStorage,scope); throw new Error("Received amounts changed; load current amounts and review again. No refund was recorded."); } }
      if (!response.ok) throw new Error("Refund is unconfirmed or the reviewed amounts changed. Check the saved submission before retrying.");
      confirmed(await response.json(),key);
    } catch (e) { setError(e instanceof Error ? e.message : "Refund was not confirmed."); }
    finally { pending.current = false; setBusy(false); onBusyChange(false); }
  }
  return <section className="space-y-3 rounded border border-line p-4"><h2>Cancel trips and record customer refunds</h2><p>PKR only, for unstarted trips with reviewed receipts. Enter agreed retained customer fees and supplier charges for every trip. Historical receipts remain unchanged. This records confirmed cash/bank refunds; it does not send money or cancel provider reservations.</p>
    {error && <p role="alert">{error}</p>}<div className="flex gap-3"><button type="button" className={button} disabled={busy || disabled} onClick={() => void load()}>Load current received amounts</button><button type="button" className={button} disabled={busy || disabled} onClick={() => void recover()}>Check saved refund</button></div>
    {rows && <form onSubmit={submit}><fieldset disabled={busy || disabled} className="space-y-3"><legend>Review recorded settlement</legend>{rows.map((row,index) => <fieldset key={row.id} className="grid gap-3 rounded border border-line p-3 sm:grid-cols-2"><legend>Trip {row.bookingNumber}</legend><p>Original received PKR {row.paid} · Original supplier cost PKR {row.cost}</p>{(["customerFee","supplierFee"] as const).map(field => <label key={field}>{field === "customerFee" ? "Retained customer fee (PKR)" : "Retained supplier cost (PKR)"}<input className={control} inputMode="decimal" required value={row[field]} onChange={event => setRows(prior => prior!.map((value,i) => i === index ? { ...value,[field]: event.target.value } : value))} /></label>)}</fieldset>)}
      <p>{valid ? `Total recorded customer refunds PKR ${formatMoneyCents(total)}` : "Use exact amounts; customer fees cannot exceed received money and supplier charges cannot exceed original cost."}</p>
      <label className="block">Refund method<select className={control} name="method" required defaultValue=""><option value="" disabled>Choose the method actually used</option><option value="CASH">Cash</option><option value="BANK">Bank</option></select></label>
      <label className="block">Reason<textarea className={control} name="reason" maxLength={1000} required /></label>
      <label className="flex gap-2"><input name="reviewed" type="checkbox" value="yes" required />I reviewed every trip and confirm any positive customer refunds have been paid using the selected method.</label>
      <label className="flex gap-2"><input name="supplierCreditReviewed" type="checkbox" value="yes" required />Supplier cost credits and retained charges reflect the agreed cancellation. A credit is not a supplier cash refund.</label>
      <button className={button} disabled={!valid}>Cancel trips and record settlement</button>
    </fieldset></form>}
  </section>;
}
