"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ReferenceInput } from "./ManagementWorkspace";
import { FlightItineraryFields } from "./FlightItineraryFields";
import { flightItineraryPayload } from "@/lib/flight-itinerary";
import { InvoiceContextFields } from "./InvoiceContextFields";
import { SavedInvoiceReferences } from "./SavedInvoiceReferences";
import { PackageComponentLinks } from "./PackageComponentLinks";
import { invoiceContextPayload } from "@/lib/invoice-context";
import { canonicalMoney } from "@/lib/staff-management";
import { moneyCents, formatMoneyCents } from "@/lib/accounting-money";
import { receiptRetryKey, savedReceiptRetryKey, clearReceiptRetry } from "@/lib/receipt-retry";

type Row = { id: number; kind: string; description: string; qty: string; buying: string; selling: string };
type Saved = { id: string; bookingNumber: string };
const control = "w-full rounded border border-line bg-white px-3 py-2";
const button = "rounded border border-line bg-white px-4 py-2 disabled:opacity-50";
const reference = (name: string, label: string, resource: string, required = false) => ({ name, label, reference: resource, required, nullable: !required, type: "String" });
const first = (): Row[] => [{ id: 0, kind: "VISA", description: "", qty: "1", buying: "", selling: "" }];
function supplierRequired(buying: string) { try { return moneyCents(buying || "0") > BigInt(0); } catch { return true; } }
function verified(raw: unknown): Saved {
  const row = raw as Saved;
  if (!row || typeof row.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(row.id) || typeof row.bookingNumber !== "string") throw new Error("Package confirmation could not be verified. Check saved submission.");
  return row;
}

export function PackageVoucher({ username, canLink = false }: { username: string; canLink?: boolean }) {
  const [revision, setRevision] = useState(0);
  return <PackageForm key={revision} username={username} canLink={canLink} onNew={() => setRevision(value => value + 1)} />;
}

function PackageForm({ username, canLink, onNew }: { username: string; canLink: boolean; onNew: () => void }) {
  const [rows, setRows] = useState<Row[]>(first), serial = useRef(1), pending = useRef(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState<Saved | null>(null);
  const scope = `package-voucher:${username}`;
  let buying = BigInt(0), selling = BigInt(0), valid = true;
  try {
    for (const row of rows) {
      if (!row.description.trim() || !/^\d+$/.test(row.qty) || Number(row.qty) < 1 || Number(row.qty) > 2147483647 || !row.buying || !row.selling) { valid = false; continue; }
      buying += moneyCents(row.buying) * BigInt(row.qty); selling += moneyCents(row.selling) * BigInt(row.qty);
    }
  } catch { valid = false; }
  const change = (id: number, field: keyof Omit<Row, "id">, value: string) => setRows(prior => prior.map(row => row.id === id ? { ...row, [field]: value } : row));
  async function recover() {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError("");
    try {
      const key = savedReceiptRetryKey(localStorage, scope);
      if (!key) throw new Error("No pending package submission is saved in this browser.");
      const response = await fetch(`/api/v1/umrah/package-vouchers/submission/${encodeURIComponent(key)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Package is unconfirmed. Preserve its original details before retrying.");
      setSaved(verified(await response.json())); clearReceiptRetry(localStorage, scope);
    } catch (e) { setError(e instanceof Error ? e.message : "Package recovery is unavailable."); }
    finally { pending.current = false; setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || busy || saved || !valid) return;
    const form = new FormData(event.currentTarget);
    if (form.get("review") !== "yes") return;
    pending.current = true; setBusy(true); setError("");
    try {
      const payload = { context: invoiceContextPayload(form), date: String(form.get("date") || ""), customerId: String(form.get("customerId") || ""), branchId: String(form.get("branchId") || "") || undefined,
        notes: String(form.get("notes") || ""), components: rows.map(row => ({ kind: row.kind, description: row.description, qty: Number(row.qty), buying: canonicalMoney(row.buying), selling: canonicalMoney(row.selling), ...(row.kind === "VISA" && form.get(`passenger_${row.id}`) ? { passengerId: String(form.get(`passenger_${row.id}`)) } : {}), supplierId: String(form.get(`supplier_${row.id}`) || "") || undefined, ...(row.kind === "TICKET" ? { flights: flightItineraryPayload(form, `flight_${row.id}_`) } : {}) })) };
      const key = await receiptRetryKey(localStorage, scope, payload);
      const response = await fetch("/api/v1/umrah/package-vouchers", { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(35000) });
      if ([400, 404].includes(response.status)) { clearReceiptRetry(localStorage, scope); throw new Error("Package rejected without saving. Check accounts, quantities and amounts."); }
      if (!response.ok) throw new Error("Package was not confirmed. Check saved submission before starting another voucher.");
      setSaved(verified(await response.json())); clearReceiptRetry(localStorage, scope);
    } catch (e) { setError(e instanceof Error && /receipt/i.test(e.message) ? "A prior package needs its original details or saved-submission review." : e instanceof Error ? e.message : "Package was not confirmed."); }
    finally { pending.current = false; setBusy(false); }
  }
  return <section className="space-y-4"><header><h1>Package voucher</h1><p>Combine visa, ticket, hotel and transport amounts in PKR. Quantity multiplies each agreed component rate. A selected visa passenger creates a document-pending processing record billed only through this package. Use quantity one and a passenger belonging to its billing customer. This voucher does not issue a visa or confirm supplier reservations. Record and review receipts from the saved package booking.</p></header>
    {error && <p role="alert">{error}</p>}
    {!saved && <button type="button" className={button} disabled={busy} onClick={() => void recover()}>Check saved submission</button>}
    {saved && <div><p role="status">Package {saved.bookingNumber} confirmed.</p><Link className="underline" href={`/admin/manage/umrah-bookings?record=${encodeURIComponent(saved.id)}`}>Review package {saved.bookingNumber}</Link><a className="mx-3 underline" href={`/api/v1/pdf/umrah-booking/${encodeURIComponent(saved.id)}?mode=INCLUDED`} target="_blank" rel="noreferrer">Package PDF</a><a className="mr-3 underline" href={`/api/v1/pdf/umrah-booking/${encodeURIComponent(saved.id)}?mode=EXCLUDED`} target="_blank" rel="noreferrer">PDF without prices</a><button type="button" className={button} onClick={onNew}>Start another package</button></div>}
    {saved && <PackageComponentLinks id={saved.id} canEdit={canLink} />}
    <form onSubmit={submit}><InvoiceContextFields disabled={busy || !!saved} />{saved && <SavedInvoiceReferences kind={"PACKAGE"} sourceId={saved.id} />}<fieldset disabled={busy || !!saved} className="space-y-4"><legend className="sr-only">Package voucher details</legend>
      <div className="grid gap-3 sm:grid-cols-3"><label>Voucher date (UTC)<input name="date" type="date" className={control} required /></label><ReferenceInput field={reference("customerId", "Billing customer", "customers", true)} value="" disabled={busy || !!saved} /><ReferenceInput field={reference("branchId", "Branch (default if blank)", "branches")} value="" disabled={busy || !!saved} /></div>
      {rows.map((row, i) => <fieldset key={row.id} className="grid gap-3 rounded border border-line bg-white p-4 sm:grid-cols-2 xl:grid-cols-3"><legend>Component {i + 1}</legend>
        <label>Service type<select className={control} value={row.kind} onChange={e => change(row.id, "kind", e.target.value)}>{["VISA", "TICKET", "HOTEL", "TRANSPORT"].map(kind => <option key={kind} value={kind}>{kind}</option>)}</select></label>
        <label>Description<input className={control} value={row.description} onChange={e => change(row.id, "description", e.target.value)} maxLength={2000} required /></label>
        <label>Quantity<input className={control} inputMode="numeric" value={row.qty} onChange={e => change(row.id, "qty", e.target.value)} required /></label>
        <label>Unit buying<input className={control} inputMode="decimal" value={row.buying} onChange={e => change(row.id, "buying", e.target.value)} required /></label>
        <label>Unit selling<input className={control} inputMode="decimal" value={row.selling} onChange={e => change(row.id, "selling", e.target.value)} required /></label>
        <ReferenceInput field={reference(`supplier_${row.id}`, `Supplier for component ${i + 1}`, "suppliers", supplierRequired(row.buying))} value="" disabled={busy || !!saved} />
        {row.kind === "VISA" && <ReferenceInput field={reference(`passenger_${row.id}`, `Visa passenger for component ${i + 1} (optional, quantity one)`, "passengers")} value="" disabled={busy || !!saved} />}
        {row.kind === "TICKET" && <FlightItineraryFields prefix={`flight_${row.id}_`} label={`Flight itinerary for component ${i + 1}`} />}
        <button type="button" className={button} disabled={rows.length <= 1} onClick={() => setRows(prior => prior.filter(value => value.id !== row.id))}>Remove component {i + 1}</button>
      </fieldset>)}
      <button type="button" className={button} disabled={rows.length >= 100} onClick={() => { const id = serial.current++; setRows(prior => [...prior, { ...first()[0], id }]); }}>Add component</button>
      <label className="block">Notes<textarea name="notes" maxLength={2000} className={control} /></label>
      <p>{valid ? `Total selling ${formatMoneyCents(selling)} · Total buying ${formatMoneyCents(buying)} · Difference ${formatMoneyCents(selling - buying)}` : "Complete descriptions, whole-number quantities and exact buying/selling rates."}</p>
      <label className="flex gap-2"><input name="review" value="yes" type="checkbox" required />I reviewed all components, suppliers, customer and final amounts.</label>
      <button type="submit" className={button} disabled={!valid}>Post package voucher</button>
    </fieldset></form>
  </section>;
}
