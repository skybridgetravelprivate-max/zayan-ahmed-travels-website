"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ReferenceInput } from "./ManagementWorkspace";
import { TransportCancellationForm } from "./TransportCancellationForm";
import { ForeignTransportRefundForm } from "./ForeignTransportRefundForm";
import { verifyForeignTransportRefundLine, type ForeignTransportRefundMetadata } from "@/lib/foreign-transport-refund";
import { TransportRefundForm } from "./TransportRefundForm";
import { FlightItineraryFields } from "./FlightItineraryFields";
import { flightItineraryPayload } from "@/lib/flight-itinerary";
import { InvoiceContextFields } from "./InvoiceContextFields";
import { SavedInvoiceReferences } from "./SavedInvoiceReferences";
import { InvoiceReceivings } from "./InvoiceReceivings";
import { QuotationCurrencyFields } from "./QuotationCurrencyFields";
import { foreignPricing, readForeignPricing, type ForeignPricingInput, type ForeignPricingSnapshot } from "../../../backend/packages/config/foreign-pricing.cjs";
import { invoiceContextPayload } from "@/lib/invoice-context";
import { canonicalMoney } from "@/lib/staff-management";
import { moneyCents, formatMoneyCents } from "@/lib/accounting-money";
import { receiptRetryKey, savedReceiptRetryKey, clearReceiptRetry } from "@/lib/receipt-retry";

type Row = { id: number; buy: string; sell: string; quotation?: ForeignPricingInput };
type Saved = { id: string; invoiceNumber: string; cancellation?: { reason: string; cancelledAt: string; accountingDate?: string; settlement?: { method: string; lines: { bookingId: string; originalPaid: string; customerFee: string; supplierFee: string; refundAmount: string; foreign?: ForeignTransportRefundMetadata }[] } } | null; bookings: { id: string; bookingNumber: string; cost?: string; sellingPrice?: string; foreignPricing?: ForeignPricingSnapshot | null }[] };
type History = { id: string; invoiceNumber: string; date: string; _count: { bookings: number } };
const control = "w-full rounded border border-line bg-white px-3 py-2";
const button = "rounded border border-line bg-white px-4 py-2 disabled:opacity-50";
function requiresSupplier(value: string) { try { return moneyCents(value) > BigInt(0); } catch { return true; } }
const ref = (name: string, label: string, reference: string, required = false) => ({ name, label, reference, required, nullable: !required, type: "String" });
function verified(raw: unknown): Saved {
  const value = raw as Saved;
  if (!value || typeof value.id !== "string" || typeof value.invoiceNumber !== "string" || !Array.isArray(value.bookings) || !value.bookings.length || value.bookings.some(row => typeof row.id !== "string" || typeof row.bookingNumber !== "string")) throw new Error("Invoice confirmation could not be verified. Check saved submission.");
  for (const booking of value.bookings) {
    const quote = readForeignPricing(booking.foreignPricing);
    if (quote && (quote.buying.baseAmount !== canonicalMoney(String(booking.cost)) || quote.selling.baseAmount !== canonicalMoney(String(booking.sellingPrice)))) throw new Error("Saved trip quotation does not reconcile.");
  }
  if (value.cancellation?.accountingDate !== undefined && (typeof value.cancellation.accountingDate !== "string" || !Number.isFinite(Date.parse(value.cancellation.accountingDate)) || new Date(value.cancellation.accountingDate).toISOString() !== value.cancellation.accountingDate)) throw new Error("Saved accounting cancellation date needs review.");
  const settlement = value.cancellation?.settlement;
  if (settlement) {
    if (!["CASH","BANK"].includes(settlement.method) || !Array.isArray(settlement.lines) || settlement.lines.length !== value.bookings.length || new Set(settlement.lines.map(row => row.bookingId)).size !== value.bookings.length) throw new Error("Refund confirmation needs review.");
    if (settlement.lines.some(row => row.foreign) && settlement.lines.some(row => !row.foreign)) throw new Error("Quoted refund must cover every trip.");
    for (const line of settlement.lines) {
      const booking = value.bookings.find(row => row.id === line.bookingId);
      if (!booking || [line.originalPaid,line.customerFee,line.supplierFee,line.refundAmount].some(value => typeof value !== "string" || canonicalMoney(value) !== value)) throw new Error("Saved refund amounts do not reconcile.");
      if (line.foreign) verifyForeignTransportRefundLine(line, booking.foreignPricing);
      else if (moneyCents(line.originalPaid) !== moneyCents(line.customerFee) + moneyCents(line.refundAmount)) throw new Error("Saved refund amounts do not reconcile.");
    }
  }
  return value;
}
export function TransportInvoice({ username, canCancel = false }: { username: string; canCancel?: boolean }) {
  const [revision, setRevision] = useState(0);
  return <TransportInvoiceForm key={revision} username={username} canCancel={canCancel} onNew={() => setRevision(v => v + 1)} />;
}
function TransportInvoiceForm({ username, canCancel, onNew }: { username: string; canCancel: boolean; onNew: () => void }) {
  const [rows, setRows] = useState<Row[]>([{ id: 0, buy: "", sell: "" }]);
  const next = useRef(1), posting = useRef(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState<Saved | null>(null);
  const [history, setHistory] = useState<History[]>([]), [page, setPage] = useState(1), [historyError, setHistoryError] = useState("");
  const scope = `transport-invoice:${username}`;
  const load = useCallback(async (page: number) => {
    setHistoryError("");
    try {
      const response = await fetch(`/api/v1/workflows/transport-invoices?page=${page}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Transport invoice history is unavailable or view permission is missing.");
      const data: unknown = await response.json();
      if (!Array.isArray(data) || data.some(row => !row || typeof row.id !== "string" || typeof row.invoiceNumber !== "string" || typeof row.date !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(row.date) || !Number.isSafeInteger(row._count?.bookings))) throw new Error("Invoice history could not be verified.");
      setHistory(data); setPage(page);
    } catch (e) { setHistoryError(e instanceof Error ? e.message : "History unavailable."); }
  }, []);
  useEffect(() => { void load(1); }, [load]);
  let buying = BigInt(0), selling = BigInt(0), valid = true;
  try { for (const row of rows) { if (!row.buy || !row.sell) valid = false; buying += moneyCents(row.buy); selling += moneyCents(row.sell); } } catch { valid = false; }
  const update = (id: number, key: "buy" | "sell", value: string) => setRows(rows => rows.map(row => row.id === id ? { ...row, [key]: value } : row));
  const updateQuotation = (id: number, quotation?: ForeignPricingInput) => setRows(prior => prior.map(row => {
    if (row.id !== id) return row;
    if (!quotation) return { ...row, quotation: undefined };
    try { const quote = foreignPricing(quotation); return { ...row, quotation, buy: quote.buying.baseAmount, sell: quote.selling.baseAmount }; }
    catch { return { ...row, quotation, buy: "", sell: "" }; }
  }));
  async function recover() {
    setBusy(true); setError("");
    try {
      const key = savedReceiptRetryKey(localStorage, scope);
      if (!key) throw new Error("No pending transport invoice is saved in this browser.");
      const response = await fetch(`/api/v1/workflows/transport-invoices/submission/${encodeURIComponent(key)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Invoice is not confirmed. Preserve and retry its original details.");
      setSaved(verified(await response.json())); clearReceiptRetry(localStorage, scope); await load(1);
    } catch (e) { setError(e instanceof Error ? e.message : "Recovery unavailable."); } finally { setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || posting.current || saved || !valid) return;
    const form = new FormData(event.currentTarget), text = (name: string) => String(form.get(name) || "");
    if (text("review") !== "yes") return;
    posting.current = true; setBusy(true); setError("");
    try {
      const payload = { context: invoiceContextPayload(form), date: text("date"), branchId: text("branchId") || undefined, notes: text("notes"), trips: rows.map(row => ({ ...(row.quotation ? { foreignPricing: row.quotation } : {}), customerId: text(`customer_${row.id}`), supplierId: text(`supplier_${row.id}`) || undefined, vehicleId: text(`vehicle_${row.id}`) || undefined, driverId: text(`driver_${row.id}`) || undefined, pickup: text(`pickup_${row.id}`), dropoff: text(`dropoff_${row.id}`), route: text(`route_${row.id}`), tripDate: text(`date_${row.id}`), tripTime: text(`time_${row.id}`), paxCount: Number(text(`pax_${row.id}`)), cost: canonicalMoney(row.buy), sellingPrice: canonicalMoney(row.sell), flights: flightItineraryPayload(form, `flight_${row.id}_`) })) };
      const key = await receiptRetryKey(localStorage, scope, payload);
      const response = await fetch("/api/v1/workflows/transport-invoices", { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(40000) });
      if ([400, 404].includes(response.status)) { clearReceiptRetry(localStorage, scope); throw new Error("Invoice rejected without posting. Check branches, active accounts, dates and vehicle capacity."); }
      if (!response.ok) throw new Error("Invoice was not confirmed. Keep its original details and check saved submission before retrying.");
      setSaved(verified(await response.json())); clearReceiptRetry(localStorage, scope); await load(1);
    } catch (e) { setError(e instanceof Error ? e.message : "Invoice was not confirmed."); } finally { posting.current = false; setBusy(false); }
  }
  async function open(id: string) {
    setBusy(true); setError("");
    try {
      if (savedReceiptRetryKey(localStorage, scope)) throw new Error("Resolve the pending invoice with its original details or saved-submission check first.");
      const response = await fetch(`/api/v1/workflows/transport-invoices/${encodeURIComponent(id)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Invoice details are unavailable.");
      setSaved(verified(await response.json()));
    } catch (e) { setError(e instanceof Error ? e.message : "Invoice details unavailable."); } finally { setBusy(false); }
  }
  return <section className="space-y-4"><header><h1>Transport invoice</h1><p>Save up to 25 trips together. Each trip has its own customer, supplier and final PKR buying/selling amounts. Times are UTC. All trips post together or none do. Record receipts separately against the saved trips.</p></header>
    {error && <p role="alert">{error}</p>}<button className={button} type="button" disabled={busy || !!saved} onClick={() => void recover()}>Check saved submission</button>
    {saved && <section className="space-y-3 rounded border border-line bg-white p-4"><p role="status">Transport invoice {saved.invoiceNumber} {saved.cancellation ? "cancelled" : "confirmed"}.</p><a className="mr-4 underline" href={`/api/v1/pdf/transport-invoice/${encodeURIComponent(saved.id)}?mode=INCLUDED`} target="_blank" rel="noreferrer">Invoice PDF</a><a className="underline" href={`/api/v1/pdf/transport-invoice/${encodeURIComponent(saved.id)}?mode=EXCLUDED`} target="_blank" rel="noreferrer">PDF without prices</a><ul>{saved.bookings.map(row => <li key={row.id}><Link className="underline" href={`/admin/manage/transport-bookings?record=${encodeURIComponent(row.id)}`}>Review trip {row.bookingNumber}</Link>{row.foreignPricing && <details><summary>Saved quotation currencies / ROE</summary><p>Buying {row.foreignPricing.buying.currency} {row.foreignPricing.buying.amount} × {row.foreignPricing.buying.roe} = PKR {row.foreignPricing.buying.baseAmount}</p><p>Selling {row.foreignPricing.selling.currency} {row.foreignPricing.selling.amount} × {row.foreignPricing.selling.roe} = PKR {row.foreignPricing.selling.baseAmount}</p></details>}</li>)}</ul><button className={button} type="button" disabled={busy} onClick={onNew}>Start another invoice</button></section>}
    {saved && !saved.cancellation && saved.bookings.map(trip => <InvoiceReceivings key={trip.id} source="transportBookingId" sourceId={trip.id} reference={trip.bookingNumber} username={username} />)}
    {saved?.cancellation && <p role="status" className="break-words">Invoice cancelled: {saved.cancellation.reason}. Recorded at {saved.cancellation.cancelledAt}.</p>}
    {saved?.cancellation?.accountingDate && saved.cancellation.accountingDate !== saved.cancellation.cancelledAt && <p>Accounting offset date: {saved.cancellation.accountingDate}. The offset retains the future invoice&apos;s effective date.</p>}
    {saved?.cancellation?.settlement && <section className="space-y-3"><h2>Recorded settlement</h2><p>Refund method: {saved.cancellation.settlement.method}. Original receipts are preserved; retained supplier charges are separate from customer fees.</p><div className="overflow-x-auto rounded border border-line"><table className="w-full text-left text-sm"><thead><tr>{["Trip","Actual received (PKR)","Customer fee (native currency or PKR)","Supplier retained cost (booked PKR)","Actual customer refund (PKR)"].map(label => <th className="p-3" key={label}>{label}</th>)}</tr></thead><tbody>{saved.cancellation.settlement.lines.map(line => <tr key={line.bookingId}>{[saved.bookings.find(row => row.id === line.bookingId)?.bookingNumber,line.originalPaid,line.foreign ? `${line.foreign.currency} ${line.foreign.customerFeeNative}` : line.customerFee,line.supplierFee,line.refundAmount].map((value,index) => <td className="border-t border-line p-3" key={index}>{value}</td>)}</tr>)}</tbody></table></div></section>}
    {saved && canCancel && !saved.cancellation && <TransportCancellationForm key={saved.id} invoiceId={saved.id} username={username} disabled={busy} onBusyChange={setBusy} onCancelled={value => setSaved(verified(value))} />}
    {saved && canCancel && !saved.cancellation && (saved.bookings.some(row => row.foreignPricing != null) ? <ForeignTransportRefundForm key={`foreign-refund:${saved.id}`} invoiceId={saved.id} username={username} disabled={busy} onBusyChange={setBusy} onCancelled={value => setSaved(verified(value))} /> : <TransportRefundForm key={`refund:${saved.id}`} invoiceId={saved.id} username={username} disabled={busy} onBusyChange={setBusy} onCancelled={value => setSaved(verified(value))} />)}
    <form onSubmit={submit}><InvoiceContextFields disabled={busy || !!saved} />{saved && <SavedInvoiceReferences kind={"TRANSPORT"} sourceId={saved.id} />}<fieldset className="space-y-4" disabled={busy || !!saved}><legend className="sr-only">Transport invoice details</legend><div className="grid gap-3 sm:grid-cols-2"><label>Entry date (UTC)<input className={control} name="date" type="date" required /></label><ReferenceInput field={ref("branchId", "Branch (default if blank)", "branches")} value="" disabled={busy || !!saved} /></div>
      {rows.map((row, index) => <fieldset key={row.id} className="grid gap-3 rounded border border-line bg-white p-4 sm:grid-cols-2 xl:grid-cols-4"><legend>Trip {index + 1}</legend><ReferenceInput field={ref(`customer_${row.id}`, "Customer", "customers", true)} value="" disabled={busy || !!saved} /><ReferenceInput field={ref(`supplier_${row.id}`, "Supplier", "suppliers", requiresSupplier(row.buy))} value="" disabled={busy || !!saved} /><ReferenceInput field={ref(`vehicle_${row.id}`, "Vehicle", "vehicles")} value="" disabled={busy || !!saved} /><ReferenceInput field={ref(`driver_${row.id}`, "Driver", "drivers")} value="" disabled={busy || !!saved} />{[["pickup", "Pickup"], ["dropoff", "Drop-off"], ["route", "Route"]].map(([key, label]) => <label key={key}>{label}<input className={control} name={`${key}_${row.id}`} maxLength={200} required={key !== "route"} /></label>)}<label>Trip date (UTC)<input className={control} name={`date_${row.id}`} type="date" required /></label><label>Trip time (UTC)<input className={control} name={`time_${row.id}`} type="time" required /></label><label>Passengers<input className={control} name={`pax_${row.id}`} type="number" min={1} max={2147483647} step={1} defaultValue={1} required /></label><label>Buying (PKR)<input className={control} inputMode="decimal" readOnly={!!row.quotation} value={row.buy} onChange={e => update(row.id, "buy", e.target.value)} required /></label><label>Selling (PKR)<input className={control} inputMode="decimal" readOnly={!!row.quotation} value={row.sell} onChange={e => update(row.id, "sell", e.target.value)} required /></label><label className="flex gap-2"><input type="checkbox" checked={!!row.quotation} onChange={event => updateQuotation(row.id, event.target.checked ? { buying: { currency: "PKR", amount: row.buy, roe: "1" }, selling: { currency: "PKR", amount: row.sell, roe: "1" } } : undefined)} />Trip quotation currencies and ROE</label>{row.quotation && <><QuotationCurrencyFields label={`Trip ${index + 1}`} value={row.quotation} onChange={value => updateQuotation(row.id, value)} /><p>Record a reviewed foreign receipt before using the quoted-refund workflow.</p></>}<FlightItineraryFields prefix={`flight_${row.id}_`} label={`Flight itinerary for trip ${index + 1}`} /><button className={button} type="button" disabled={rows.length === 1} onClick={() => setRows(rows => rows.filter(r => r.id !== row.id))}>Remove trip {index + 1}</button></fieldset>)}
      <button className={button} type="button" disabled={rows.length >= 25} onClick={() => setRows(rows => [...rows, { id: next.current++, buy: "", sell: "" }])}>Add trip</button><label className="block">Notes<input className={control} name="notes" maxLength={2000} /></label><p aria-live="polite">{valid ? `Buying ${formatMoneyCents(buying)} · Selling ${formatMoneyCents(selling)} · Profit ${formatMoneyCents(selling - buying)} PKR` : "Complete buying and selling amounts with up to two decimal places."}</p><label className="flex gap-2"><input type="checkbox" name="review" value="yes" required />I reviewed all trips, accounts and amounts and authorize posting.</label><button className={button} disabled={!valid}>Post transport invoice</button></fieldset></form>
    <section className="space-y-2"><h2>Transport invoice history</h2>{historyError && <p role="alert">{historyError}</p>}<button className={button} type="button" disabled={busy} onClick={() => void load(page)}>Reload invoices</button><ul>{history.map(row => <li key={row.id}><button className="underline" type="button" disabled={busy} onClick={() => void open(row.id)}>{row.invoiceNumber} · {row.date.slice(0, 10)} · {row._count.bookings} trips</button></li>)}</ul><nav aria-label="Invoice pages"><button className={button} type="button" disabled={busy || page === 1} onClick={() => void load(page - 1)}>Previous</button><span className="px-3">Page {page}</span><button className={button} type="button" disabled={busy || history.length < 50} onClick={() => void load(page + 1)}>Next</button></nav></section>
  </section>;
}
