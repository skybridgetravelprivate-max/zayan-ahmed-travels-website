"use client";
import { useRef, useState, type FormEvent } from "react";
import { clearReceiptRetry, receiptRetryKey, savedReceiptRetryKey } from "@/lib/receipt-retry";

export function TransportCancellationForm({ invoiceId, username, onCancelled, onBusyChange, disabled = false }: { invoiceId: string; username: string; disabled?: boolean; onCancelled: (value: unknown) => void; onBusyChange: (busy: boolean) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const posting = useRef(false), scope = `transport-cancel:${username}:${invoiceId}`;
  const button = "rounded border border-line bg-white px-4 py-2 disabled:opacity-50";
  function confirmed(value: unknown, key: string) {
    const row = value as { id?: string; cancellation?: { reason?: string; cancelledAt?: string }; bookings?: { status?: string }[] };
    if (row?.id !== invoiceId || typeof row.cancellation?.reason !== "string" || typeof row.cancellation.cancelledAt !== "string" || !Array.isArray(row.bookings) || !row.bookings.length || row.bookings.some(row => row.status !== "CANCELLED")) throw new Error("Cancellation confirmation requires review.");
    onCancelled(value);
    if (savedReceiptRetryKey(localStorage, scope) === key) clearReceiptRetry(localStorage, scope);
  }
  async function recover() {
    if (busy || disabled || posting.current) return; setBusy(true); onBusyChange(true); setError("");
    try {
      const key = savedReceiptRetryKey(localStorage, scope);
      if (!key) throw new Error("No pending cancellation is saved in this browser.");
      const response = await fetch(`/api/v1/workflows/transport-invoices/${encodeURIComponent(invoiceId)}/cancellation/submission/${encodeURIComponent(key)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Cancellation is not confirmed. Preserve its original reason and retry its original submission.");
      confirmed(await response.json(), key);
    } catch (e) { setError(e instanceof Error ? e.message.replace(/receipt/gi, "cancellation") : "Cancellation recovery unavailable."); } finally { setBusy(false); onBusyChange(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || disabled || posting.current) return;
    const form = new FormData(event.currentTarget); if (form.get("reviewed") !== "yes") return;
    posting.current = true; setBusy(true); onBusyChange(true); setError("");
    try {
      const payload = { reason: String(form.get("reason") || "").trim(), reviewed: true };
      const key = await receiptRetryKey(localStorage, scope, payload);
      const response = await fetch(`/api/v1/workflows/transport-invoices/${encodeURIComponent(invoiceId)}/cancel`, { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(40000) });
      if ([400, 404].includes(response.status)) { if (savedReceiptRetryKey(localStorage, scope) === key) clearReceiptRetry(localStorage, scope); throw new Error("Cancellation was rejected without changes. Paid, completed or inconsistent trips require separate review."); }
      if (!response.ok) throw new Error("Cancellation is unconfirmed. Check its saved submission before retrying the original reason.");
      confirmed(await response.json(), key);
    } catch (e) { setError(e instanceof Error ? e.message.replace(/receipt/gi, "cancellation") : "Cancellation is not confirmed."); } finally { posting.current = false; setBusy(false); onBusyChange(false); }
  }
  return <section className="space-y-3 rounded border border-line p-4"><h2>Cancel unpaid transport invoice</h2><p>This cancels every unstarted, wholly unpaid trip and offsets the recorded sale and supplier cost. Supplier reservations and cash refunds require separate confirmation.</p>{error && <p role="alert">{error}</p>}
    <button className={button} type="button" disabled={busy || disabled} onClick={() => void recover()}>Check saved cancellation</button>
    <form onSubmit={submit}><fieldset className="space-y-3" disabled={busy || disabled}><legend>Review cancellation</legend><label className="block">Cancellation reason<textarea name="reason" maxLength={1000} required className="w-full rounded border border-line bg-white px-3 py-2" /></label><label className="flex gap-2"><input type="checkbox" name="reviewed" value="yes" required />I reviewed all trips and authorize cancellation of their recorded sale and cost.</label><button className={button}>Cancel all unpaid trips</button></fieldset></form>
  </section>;
}
