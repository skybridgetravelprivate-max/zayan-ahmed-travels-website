"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ReferenceInput } from "./ManagementWorkspace";
import { canonicalMoney } from "@/lib/staff-management";
import { moneyCents, formatMoneyCents } from "@/lib/accounting-money";
import { clearReceiptRetry, hasPendingReceipt, receiptRetryKey, savedReceiptRetryKey } from "@/lib/receipt-retry";

type Candidate = { source: string; sourceId: string; number: string; outstanding: string };
type Selection = { customerId: string; branchId: string; customer: string; branch: string; rows: Candidate[]; truncated: boolean };
type Allocation = { id: number; reference: string; amount: string };
type History = { rows: { id: string; batchNumber: string; createdAt: string; amount: string; method: string; customer: { fullName: string }; branch: { name: string } }[]; page: number; total: number };
type Saved = { id: string; batchNumber: string; amount: string; method: string; reviewed: boolean; customer: { fullName: string }; branch: { name: string }; receipts: { id: string; receiptNo: string; amount: string; booking?: { bookingNumber: string } | null; ticketSale?: { ticketNumber: string | null } | null; hotelBooking?: { bookingNumber: string } | null; transportBooking?: { bookingNumber: string } | null; serviceInvoice?: { invoiceNumber: string } | null }[] };
const sources = ["bookingId", "ticketSaleId", "hotelBookingId", "transportBookingId", "starBookingId", "serviceInvoiceId"];
const control = "w-full rounded border border-line bg-white px-3 py-2";
const button = "rounded border border-line bg-white px-4 py-2 disabled:opacity-50";
function verified(raw: unknown): Saved {
  const row = raw as Saved;
  if (!row || !/^rb_[a-f0-9]{64}$/.test(row.id) || typeof row.batchNumber !== "string" || typeof row.reviewed !== "boolean" || typeof row.customer?.fullName !== "string" || typeof row.branch?.name !== "string" || !["CASH", "BANK"].includes(row.method) || !Array.isArray(row.receipts) || !row.receipts.length || row.receipts.length > 25 || row.receipts.some(receipt => typeof receipt.id !== "string" || typeof receipt.receiptNo !== "string") || moneyCents(row.amount) !== row.receipts.reduce((sum, receipt) => sum + moneyCents(receipt.amount), BigInt(0))) throw new Error("Saved receipt batch could not be verified. Check saved submission.");
  return row;
}

export function ReceiptBatchForm({ username }: { username: string }) {
  const [revision, setRevision] = useState(0);
  return <BatchForm key={revision} username={username} onNew={() => setRevision(value => value + 1)} />;
}

function BatchForm({ username, onNew }: { username: string; onNew: () => void }) {
  const [selection, setSelection] = useState<Selection | null>(null), [rows, setRows] = useState<Allocation[]>([{ id: 0, reference: "", amount: "" }]);
  const [amount, setAmount] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState<Saved | null>(null), [submissionKey, setSubmissionKey] = useState("");
  const [history, setHistory] = useState<History | null>(null), [historyError, setHistoryError] = useState("");
  const serial = useRef(1), posting = useRef(false);
  const loadHistory = useCallback(async (page: number) => {
    setHistoryError("");
    try {
      const response = await fetch(`/api/v1/finance/receipt-batches?page=${page}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Receipt batch history is unavailable.");
      const value = await response.json();
      if (!value || !Number.isSafeInteger(value.page) || !Number.isSafeInteger(value.total) || !Array.isArray(value.rows) || value.rows.length > 25 || value.rows.some((row: History["rows"][number]) => !row || !/^rb_[a-f0-9]{64}$/.test(row.id) || typeof row.batchNumber !== "string" || typeof row.createdAt !== "string" || typeof row.customer?.fullName !== "string" || typeof row.branch?.name !== "string" || moneyCents(row.amount) <= BigInt(0))) throw new Error("Receipt batch history could not be verified.");
      setHistory(value);
    } catch (e) { setHistoryError(e instanceof Error ? e.message : "History unavailable."); }
  }, []);
  useEffect(() => { void loadHistory(1); }, [loadHistory]);
  let total = BigInt(0), valid = true;
  try {
    const selected = rows.map(row => row.reference);
    for (const row of rows) { const value = moneyCents(row.amount); if (!row.reference || !row.amount || value <= BigInt(0)) valid = false; total += value; }
    if (new Set(selected).size !== selected.length || total <= BigInt(0) || !amount || moneyCents(amount) !== total) valid = false;
  } catch { valid = false; }
  const change = (id: number, field: "reference" | "amount", value: string) => setRows(prior => prior.map(row => row.id === id ? { ...row, [field]: value } : row));
  const clearOwnKey = (key: string) => { if (savedReceiptRetryKey(localStorage, username) === key) clearReceiptRetry(localStorage, username); };

  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || posting.current) return;
    const form = new FormData(event.currentTarget), customerId = String(form.get("customerId") || ""), branchId = String(form.get("branchId") || "");
    setBusy(true); setError("");
    try {
      if (hasPendingReceipt(localStorage, username)) throw new Error("Resolve the pending receipt from its original form or check saved batch before choosing another payment.");
      const query = new URLSearchParams({ customerId, branchId, q: String(form.get("q") || "") });
      const response = await fetch(`/api/v1/finance/receipt-batches/candidates?${query}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Outstanding invoices could not be loaded. Check the selected customer and branch.");
      const data = await response.json();
      if (typeof data.customer !== "string" || typeof data.branch !== "string" || typeof data.truncated !== "boolean" || !Array.isArray(data.rows) || data.rows.length > 250 || data.rows.some((row: Candidate) => !row || !sources.includes(row.source) || !/^[A-Za-z0-9_-]{1,80}$/.test(row.sourceId) || typeof row.number !== "string" || moneyCents(row.outstanding) <= BigInt(0))) throw new Error("Invoice list could not be verified.");
      setSelection({ ...data, customerId, branchId });
    } catch (e) { setError(e instanceof Error ? e.message : "Invoice list unavailable."); } finally { setBusy(false); }
  }

  async function recover() {
    if (busy || posting.current) return; setBusy(true); setError("");
    try {
      const key = savedReceiptRetryKey(localStorage, username);
      if (!key) throw new Error("No pending receipt is saved in this browser.");
      const response = await fetch(`/api/v1/finance/receipt-batches/submission/${encodeURIComponent(key)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("No batch is confirmed for this pending receipt. Keep its original details and review the originating receipt form.");
      const value = verified(await response.json()); setSaved(value); setSubmissionKey(key); if (value.reviewed) clearOwnKey(key);
    } catch (e) { setError(e instanceof Error ? e.message : "Batch recovery unavailable."); } finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || posting.current || saved || !selection || !valid) return;
    const form = new FormData(event.currentTarget); if (form.get("review") !== "yes") return;
    posting.current = true; setBusy(true); setError("");
    try {
      const payload = { customerId: selection.customerId, branchId: selection.branchId, amount: canonicalMoney(amount), method: String(form.get("method")), notes: String(form.get("notes") || ""), allocations: rows.map(row => {
        const candidate = selection.rows.find(candidate => `${candidate.source}:${candidate.sourceId}` === row.reference);
        if (!candidate) throw new Error("Choose an invoice from the loaded list.");
        return { source: candidate.source, sourceId: candidate.sourceId, amount: canonicalMoney(row.amount) };
      }).sort((a, b) => `${a.source}:${a.sourceId}`.localeCompare(`${b.source}:${b.sourceId}`)) };
      const key = await receiptRetryKey(localStorage, username, payload); setSubmissionKey(key);
      const response = await fetch("/api/v1/finance/receipt-batches", { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(40000) });
      if ([400, 404].includes(response.status)) { clearOwnKey(key); throw new Error("The whole batch was rejected without posting. Reload current balances and check every allocation."); }
      if (!response.ok) throw new Error("Batch is not confirmed. Preserve its original allocations and check saved submission before retrying.");
      const value = verified(await response.json()); setSaved(value); if (value.reviewed) clearOwnKey(key); await loadHistory(1);
    } catch (e) { setError(e instanceof Error ? e.message : "Batch was not confirmed."); } finally { posting.current = false; setBusy(false); }
  }

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!saved || busy || new FormData(event.currentTarget).get("acknowledge") !== "yes") return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/v1/finance/receipt-batches/${encodeURIComponent(saved.id)}/review`, { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reviewed: true }), signal: AbortSignal.timeout(40000) });
      if (!response.ok || (await response.json()).ok !== true) throw new Error("Batch review was not confirmed. Check saved submission before another payment.");
      clearOwnKey(submissionKey); setSaved({ ...saved, reviewed: true });
    } catch (e) { setError(e instanceof Error ? e.message : "Batch review unavailable."); } finally { setBusy(false); }
  }

  async function openBatch(id: string) {
    if (busy || posting.current) return; setBusy(true); setError("");
    try {
      if (hasPendingReceipt(localStorage, username)) throw new Error("Resolve the pending receipt with its original form or saved-batch check first.");
      const response = await fetch(`/api/v1/finance/receipt-batches/${encodeURIComponent(id)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Saved receipt batch requires review or is unavailable.");
      setSaved(verified(await response.json())); setSubmissionKey("");
    } catch (e) { setError(e instanceof Error ? e.message : "Saved receipt batch unavailable."); } finally { setBusy(false); }
  }

  return <section className="space-y-4 border-t border-line pt-6" aria-label="Multiple invoice receipt">
    <header><h2>Receive against multiple invoices</h2><p>PKR only. Allocate the received amount explicitly to up to 25 invoices for one customer and branch. All receipts post together, or none do. Review the saved allocations before recording another payment.</p></header>
    {error && <p role="alert">{error}</p>}
    {!saved && <button className={button} type="button" disabled={busy} onClick={() => void recover()}>Check saved receipt batch</button>}
    {!selection && !saved && <form onSubmit={load}><fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2"><legend>Select outstanding invoices</legend>
      <ReferenceInput field={{ name: "customerId", label: "Receipt customer", reference: "customers", required: true, nullable: false, type: "String" }} value="" disabled={busy} />
      <ReferenceInput field={{ name: "branchId", label: "Receipt branch", reference: "branches", required: true, nullable: false, type: "String" }} value="" disabled={busy} />
      <label>Invoice number search (optional)<input name="q" maxLength={100} className={control} /></label><button className={button}>Load outstanding invoices</button>
    </fieldset></form>}
    {selection && !saved && <form onSubmit={submit}><fieldset disabled={busy} className="space-y-4"><legend>Receipt allocations</legend><p>Customer: {selection.customer} · Branch: {selection.branch}</p>
      <button className={button} type="button" onClick={() => { try { if (hasPendingReceipt(localStorage, username)) throw new Error("Resolve the pending receipt first."); setSelection(null); setRows([{ id: 0, reference: "", amount: "" }]); } catch (e) { setError(e instanceof Error ? e.message : "Selection could not be changed."); } }}>Change invoice selection</button>
      {selection.truncated && <p>Latest 50 records per service are shown. Narrow the invoice number search to find older invoices.</p>}
      {!selection.rows.length && <p>No outstanding invoices matched this selection.</p>}
      {rows.map((row, index) => <div key={row.id} className="grid gap-3 rounded border border-line bg-white p-3 sm:grid-cols-3"><label>Invoice {index + 1}<select className={control} value={row.reference} onChange={e => change(row.id, "reference", e.target.value)} required><option value="">Select invoice</option>{selection.rows.map(candidate => { const value = `${candidate.source}:${candidate.sourceId}`; return <option key={value} value={value} disabled={rows.some(other => other.id !== row.id && other.reference === value)}>{candidate.number} · Due {candidate.outstanding}</option>; })}</select></label><label>Allocation {index + 1} (PKR)<input className={control} inputMode="decimal" value={row.amount} onChange={e => change(row.id, "amount", e.target.value)} required /></label><button className={button} type="button" disabled={rows.length <= 1} onClick={() => setRows(prior => prior.filter(other => other.id !== row.id))}>Remove allocation {index + 1}</button></div>)}
      <button className={button} type="button" disabled={rows.length >= 25} onClick={() => { const id = serial.current++; setRows(prior => [...prior, { id, reference: "", amount: "" }]); }}>Add allocation</button>
      <div className="grid gap-3 sm:grid-cols-2"><label>Received amount (PKR)<input className={control} inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} required /></label><label>Receipt method<select className={control} name="method"><option value="CASH">Cash</option><option value="BANK">Bank</option></select></label></div>
      <label className="block">Receipt notes<textarea className={control} name="notes" maxLength={2000} /></label><p aria-live="polite">Allocated: {formatMoneyCents(total)} PKR. The allocated total must exactly equal the received amount.</p>
      <label className="flex gap-2"><input type="checkbox" name="review" value="yes" required />I checked the customer, branch, each invoice allocation and the received amount.</label><button className={button} disabled={!valid || !selection.rows.length}>Post receipt batch</button>
    </fieldset></form>}
    {saved && <section className="space-y-3 rounded border border-line bg-white p-4" aria-label="Saved receipt batch"><p role="status">Receipt batch {saved.batchNumber} confirmed: {canonicalMoney(saved.amount)} {saved.method}.</p><p>{saved.customer.fullName} · {saved.branch.name}</p><a className="mr-4 underline" href={`/api/v1/pdf/receipt-batch/${encodeURIComponent(saved.id)}?mode=INCLUDED`} target="_blank" rel="noreferrer">Receipt batch PDF</a><ul className="space-y-2">{saved.receipts.map(receipt => <li key={receipt.id}>{receipt.receiptNo} · {receipt.serviceInvoice?.invoiceNumber || receipt.ticketSale?.ticketNumber || receipt.hotelBooking?.bookingNumber || receipt.transportBooking?.bookingNumber || receipt.booking?.bookingNumber || "Linked invoice"} · {canonicalMoney(receipt.amount)} PKR <a className="underline" href={`/api/v1/pdf/receipt/${encodeURIComponent(receipt.id)}?mode=INCLUDED`} target="_blank" rel="noreferrer">Receipt PDF</a></li>)}</ul>
      {saved.reviewed ? <><p>All saved allocations have been reviewed.</p><button className={button} type="button" disabled={busy} onClick={onNew}>Start another receipt batch</button></> : <form onSubmit={review}><fieldset disabled={busy}><legend>Review saved allocations</legend><label className="flex gap-2"><input type="checkbox" name="acknowledge" value="yes" required />I reviewed every saved receipt and invoice allocation.</label><button className={button}>Acknowledge receipt batch</button></fieldset></form>}
    </section>}
    <section className="space-y-3" aria-label="Receipt batch history"><h3>Receipt batch history</h3>{historyError && <p role="alert">{historyError}</p>}<button className={button} type="button" disabled={busy} onClick={() => void loadHistory(history?.page || 1)}>Reload receipt batches</button>{history && <><ul className="space-y-2">{history.rows.map(row => <li key={row.id}><button type="button" className="text-left underline" disabled={busy} onClick={() => void openBatch(row.id)}>{row.batchNumber} · {row.createdAt.slice(0, 10)} · {row.customer.fullName} · {canonicalMoney(row.amount)} {row.method}</button></li>)}</ul><nav aria-label="Receipt batch pages"><button className={button} type="button" disabled={busy || history.page <= 1} onClick={() => void loadHistory(history.page - 1)}>Previous receipt batches</button><span className="px-3">Page {history.page}</span><button className={button} type="button" disabled={busy || history.page * 25 >= history.total} onClick={() => void loadHistory(history.page + 1)}>Next receipt batches</button></nav></>}</section>
  </section>;
}
