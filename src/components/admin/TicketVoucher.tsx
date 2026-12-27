"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { ticketGds, ticketSectorTypes } from "../../../backend/packages/config/ticket-route-details.cjs";
import { foreignPricing, readForeignPricing, type ForeignPricingInput, type ForeignPricingSnapshot } from "../../../backend/packages/config/foreign-pricing.cjs";
import { QuotationCurrencyFields } from "./QuotationCurrencyFields";
import { ticketPricing, readTicketPricing, type TicketPricingInput, type TicketPricingSnapshot } from "../../../backend/packages/config/ticket-pricing.cjs";
import { TicketPricingFields, SavedTicketPricing, emptyTicketPricing } from "./TicketPricingFields";
import { ReferenceInput } from "./ManagementWorkspace";
import { InvoiceContextFields } from "./InvoiceContextFields";
import { SavedInvoiceReferences } from "./SavedInvoiceReferences";
import { InvoiceReceivings } from "./InvoiceReceivings";
import { invoiceContextPayload } from "@/lib/invoice-context";
import { parseTicketAllocation, type TicketAllocation, type AllocationFlight } from "@/lib/ticket-allocation";
import { canonicalMoney } from "@/lib/staff-management";
import { moneyCents, formatMoneyCents } from "@/lib/accounting-money";
import { receiptRetryKey, savedReceiptRetryKey, clearReceiptRetry } from "@/lib/receipt-retry";

type Row = { id: number; net: string; cost: string; quotation?: ForeignPricingInput; ticketPricing?: TicketPricingInput; flights: { id: number; snapshot?: AllocationFlight }[] };
type Confirmation = { id: string; voucherNumber: string; tickets: { id: string; ticketNumber: string; net: string; cost: string; currency?: string; foreignPricing?: ForeignPricingSnapshot | null; ticketPricing?: TicketPricingSnapshot | null }[] };
const control = "w-full rounded border border-line bg-white px-3 py-2";
const button = "rounded border border-line bg-white px-4 py-2 disabled:opacity-50";
const subscribe = (changed: () => void) => { window.addEventListener("storage", changed); return () => window.removeEventListener("storage", changed); };
const referenceField = (name: string, label: string, reference: string, required = false) => ({ name, label, reference, required, nullable: !required, type: "String" });
function requiresSupplier(cost: string) { try { return moneyCents(cost || "0") > BigInt(0); } catch { return true; } }
function confirmation(raw: unknown): Confirmation {
  const value = raw as Confirmation;
  if (!value || typeof value.id !== "string" || typeof value.voucherNumber !== "string" || !Array.isArray(value.tickets) || !value.tickets.length || value.tickets.length > 25 || value.tickets.some(t => !t || typeof t.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(t.id) || typeof t.ticketNumber !== "string" || typeof t.net !== "string" || typeof t.cost !== "string")) throw new Error("Ticket confirmation could not be verified. Check saved submission.");
  for (const ticket of value.tickets) {
    const quotation = readForeignPricing(ticket.foreignPricing);
    const detailed = readTicketPricing(ticket.ticketPricing);
    if (quotation && (ticket.currency !== "PKR" || quotation.buying.baseAmount !== canonicalMoney(ticket.cost) || quotation.selling.baseAmount !== canonicalMoney(ticket.net))) throw new Error("Saved ticket quotation does not reconcile. Review its voucher history.");
    if (detailed && (!quotation || quotation.buying.amount !== detailed.buying || quotation.selling.amount !== detailed.selling)) throw new Error("Saved ticket price adjustments need review.");
  }
  return value;
}

function pricedRow(row: Row, quotation?: ForeignPricingInput, detailed?: TicketPricingInput): Row {
  let quote = quotation;
  try {
    if (detailed) {
      const result = ticketPricing(detailed);
      quote = quote || { buying: { currency: "PKR", amount: "", roe: "1" }, selling: { currency: "PKR", amount: "", roe: "1" } };
      quote = { buying: { ...quote.buying, amount: result.buying }, selling: { ...quote.selling, amount: result.selling } };
    }
    if (!quote) return { ...row, quotation: undefined, ticketPricing: undefined };
    const converted = foreignPricing(quote);
    return { ...row, quotation: quote, ticketPricing: detailed, cost: converted.buying.baseAmount, net: converted.selling.baseAmount };
  } catch {
    return { ...row, quotation: quote || { buying: { currency: "PKR", amount: "", roe: "1" }, selling: { currency: "PKR", amount: "", roe: "1" } }, ticketPricing: detailed, cost: "", net: "" };
  }
}

export function TicketVoucher({ username, seatBookingId = "" }: { username: string; seatBookingId?: string }) {
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<{ id: string; value?: TicketAllocation; error?: string }>({ id: "" });
  useEffect(() => {
    if (!seatBookingId) return;
    const controller = new AbortController();
    fetch(`/api/v1/workflows/ticket-seat-bookings/${encodeURIComponent(seatBookingId)}`, { cache: "no-store", redirect: "error", signal: controller.signal })
      .then(async response => { if (!response.ok) throw new Error("Seat allocation is unavailable. Reload group seat bookings."); return parseTicketAllocation(await response.json(), seatBookingId); })
      .then(value => { if (!controller.signal.aborted) setLoaded({ id: seatBookingId, value }); })
      .catch(error => { if (!controller.signal.aborted) setLoaded({ id: seatBookingId, error: error instanceof Error ? error.message : "Seat allocation unavailable." }); });
    return () => controller.abort();
  }, [seatBookingId]);
  if (seatBookingId && loaded.id !== seatBookingId) return <p role="status">Loading confirmed seat allocation…</p>;
  if (seatBookingId && loaded.error) return <p role="alert">{loaded.error} <Link href="/admin/group-seats">Return to group seat bookings</Link></p>;
  return <TicketVoucherForm key={`${seatBookingId}:${revision}`} username={username} allocation={seatBookingId ? loaded.value : undefined} fresh={() => setRevision(v => v + 1)} />;
}
function TicketVoucherForm({ username, fresh, allocation }: { username: string; fresh: () => void; allocation?: TicketAllocation }) {
  const [rows, setRows] = useState<Row[]>([{ id: 0, net: "", cost: "", flights: allocation?.flights.map((snapshot, id) => ({ id, snapshot })) || [] }]);
  const serial = useRef(1), flightSerial = useRef(allocation?.flights.length || 0), pending = useRef(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [saved, setSaved] = useState<Confirmation | null>(null), [uncertain, setUncertain] = useState(false);
  const scope = `ticket-voucher:${username}`;
  const savedKey = useSyncExternalStore(subscribe, () => { try { return savedReceiptRetryKey(localStorage, scope) || ""; } catch { return "!unavailable"; } }, () => "!loading");
  const blocked = savedKey.startsWith("!");
  let selling = BigInt(0), buying = BigInt(0), valid = true;
  try { for (const row of rows) { if (!row.net || !row.cost) valid = false; selling += moneyCents(row.net); buying += moneyCents(row.cost); } } catch { valid = false; }
  const change = (id: number, field: "net" | "cost", value: string) => setRows(old => old.map(row => row.id === id ? { ...row, [field]: value } : row));
  const changeQuotation = (id: number, quotation?: ForeignPricingInput) => setRows(old => old.map(row => row.id === id ? pricedRow(row, quotation, row.ticketPricing) : row));
  const changeDetailed = (id: number, detailed?: TicketPricingInput) => setRows(old => old.map(row => row.id === id ? pricedRow(row, row.quotation, detailed) : row));
  async function recover() {
    if (busy) return; setBusy(true); setError("");
    try {
      const key = savedReceiptRetryKey(localStorage, scope);
      if (!key) throw new Error("No saved submission is available.");
      const response = await fetch(`/api/v1/workflows/ticket-vouchers/submission/${encodeURIComponent(key)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Ticket voucher remains unconfirmed. Preserve and retry its original details.");
      setSaved(confirmation(await response.json())); clearReceiptRetry(localStorage, scope); setUncertain(false);
    } catch (e) { setError(e instanceof Error ? e.message : "Ticket recovery is unavailable."); } finally { setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (pending.current || busy || saved || !valid) return;
    const form = new FormData(event.currentTarget); if (form.get("review") !== "yes") return;
    pending.current = true; setBusy(true); setError("");
    try {
      const text = (name: string) => String(form.get(name) || "");
      const optional = (name: string) => text(name) || undefined;
      const instant = (name: string) => text(name) ? new Date(text(name) + "Z").toISOString() : undefined;
      const payload = { ...(optional("seatBookingId") ? { seatBookingId: optional("seatBookingId") } : {}), context: invoiceContextPayload(form), date: text("date"), branchId: optional("branchId"), notes: text("notes"), tickets: rows.map(row => ({ ...(row.quotation ? { foreignPricing: row.quotation } : {}), ...(row.ticketPricing ? { ticketPricing: row.ticketPricing } : {}), flights: row.flights.length ? row.flights.map(leg => ({ flightNumber: text(`leg_${row.id}_${leg.id}_number`), from: text(`leg_${row.id}_${leg.id}_from`), to: text(`leg_${row.id}_${leg.id}_to`), departureAt: instant(`leg_${row.id}_${leg.id}_departure`), arrivalAt: instant(`leg_${row.id}_${leg.id}_arrival`) })) : undefined, gds: optional(`gds_${row.id}`), sectorType: optional(`sectorType_${row.id}`), ticketNumber: text(`ticket_${row.id}`), customerId: text(`customer_${row.id}`), supplierId: optional(`supplier_${row.id}`), passengerId: optional(`passenger_${row.id}`), pnrId: optional(`pnr_${row.id}`), airlineId: optional(`airline_${row.id}`), sector: optional(`sector_${row.id}`), flightNumber: optional(`flight_${row.id}`), departureAt: instant(`departure_${row.id}`), arrivalAt: instant(`arrival_${row.id}`), cabin: optional(`cabin_${row.id}`), baggage: optional(`baggage_${row.id}`), fare: canonicalMoney(text(`fare_${row.id}`) || "0"), tax: canonicalMoney(text(`tax_${row.id}`) || "0"), discount: canonicalMoney(text(`discount_${row.id}`) || "0"), net: canonicalMoney(row.net), cost: canonicalMoney(row.cost) })) };
      const key = await receiptRetryKey(localStorage, scope, payload); setUncertain(true);
      const response = await fetch("/api/v1/workflows/ticket-vouchers", { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(35000) });
      if ([400, 404].includes(response.status)) { clearReceiptRetry(localStorage, scope); setUncertain(false); throw new Error("Voucher rejected without saving any tickets. Check active accounts, branch links, ticket numbers and amounts."); }
      if (!response.ok) throw new Error("Voucher was not confirmed. Check saved submission before starting another voucher.");
      setSaved(confirmation(await response.json())); clearReceiptRetry(localStorage, scope); setUncertain(false);
    } catch (e) { setError(e instanceof Error && /receipt/i.test(e.message) ? "An earlier ticket voucher needs its original details or saved-submission review." : e instanceof Error ? e.message : "Ticket voucher was not confirmed."); }
    finally { pending.current = false; setBusy(false); }
  }
  return <section className="space-y-4"><header><h1>Multi-ticket voucher</h1><p>PKR tickets saved together in one transaction. Customer selling and supplier buying are independent final amounts. Tickets are issued unpaid; record and review receipts from the saved ticket records. Voucher date is UTC; flight date/time inputs below are UTC.</p></header>
    {error && <p role="alert">{error}</p>}{savedKey === "!unavailable" && <p role="alert">Submission recovery storage is unavailable. Review ticket history before posting.</p>}
    {(uncertain || (savedKey && !blocked)) && !saved && <button className={button} disabled={busy} onClick={() => void recover()}>Check saved submission</button>}
    {saved && <div className="rounded border border-line bg-white p-4"><p role="status">Voucher {saved.voucherNumber}: {saved.tickets.length} tickets confirmed.</p><Link className="underline" href={`/admin/manage/entry-vouchers?record=${encodeURIComponent(saved.id)}`}>Review saved voucher {saved.voucherNumber}</Link><ul>{saved.tickets.map(t => <li key={t.id}><Link className="underline" href={`/admin/manage/tickets?record=${encodeURIComponent(t.id)}`}>Review ticket {t.ticketNumber}</Link>{t.foreignPricing && <details><summary>Saved quotation currencies / ROE</summary><p>Buying {t.foreignPricing.buying.currency} {t.foreignPricing.buying.amount} × {t.foreignPricing.buying.roe} = PKR {t.foreignPricing.buying.baseAmount}</p><p>Selling {t.foreignPricing.selling.currency} {t.foreignPricing.selling.amount} × {t.foreignPricing.selling.roe} = PKR {t.foreignPricing.selling.baseAmount}</p></details>}{t.ticketPricing && t.foreignPricing && <SavedTicketPricing value={t.ticketPricing} buyingCurrency={t.foreignPricing.buying.currency} sellingCurrency={t.foreignPricing.selling.currency} />}</li>)}</ul>{allocation ? <Link className={button} href="/admin/group-seats">Review remaining group seats</Link> : <button type="button" className={button} onClick={fresh}>Start another voucher</button>}</div>}
    {saved && saved.tickets.map(ticket => <InvoiceReceivings key={ticket.id} source="ticketSaleId" sourceId={ticket.id} reference={ticket.ticketNumber} username={username} />)}
    <form onSubmit={submit}><InvoiceContextFields disabled={busy || !!saved} />{saved && <SavedInvoiceReferences kind={"TICKET"} sourceId={saved.id} />}<fieldset disabled={busy || !!saved || blocked} className="space-y-4"><legend className="sr-only">Ticket voucher details</legend>
      <div className="grid gap-3 sm:grid-cols-2"><label>Voucher date (UTC)<input name="date" type="date" className={control} required /></label><ReferenceInput field={referenceField("branchId", "Branch (default if blank)", "branches")} value={allocation?.branchId || ""} disabled={busy || !!saved} /></div>
      {allocation ? <input type="hidden" name="seatBookingId" value={allocation.id} /> : <p><Link className="underline" href="/admin/group-seats">Select confirmed group seats</Link> to issue tickets against an existing allocation.</p>}
      {allocation && <p>Allocation {allocation.bookingNumber} · Group {allocation.groupNumber} · Customer {allocation.customerName} · {allocation.available} unissued seats when loaded. Availability is checked again atomically on posting.</p>}
      {rows.map((row, i) => <fieldset className="grid gap-3 rounded border border-line bg-white p-4 sm:grid-cols-2 xl:grid-cols-3" key={row.id}><legend>Ticket {i + 1}</legend>
        <label>Ticket number<input name={`ticket_${row.id}`} className={control} maxLength={300} required /></label>
        <ReferenceInput field={referenceField(`customer_${row.id}`, `Customer for ticket ${i + 1}`, "customers", true)} value={allocation?.customerId || ""} disabled={busy || !!saved} />
        <ReferenceInput field={referenceField(`supplier_${row.id}`, `Supplier for ticket ${i + 1}`, "suppliers", requiresSupplier(row.cost))} value={allocation?.supplierId || ""} disabled={busy || !!saved} />
        <ReferenceInput field={referenceField(`passenger_${row.id}`, `Passenger for ticket ${i + 1}`, "passengers", !!allocation)} value="" disabled={busy || !!saved} />
        <ReferenceInput field={referenceField(`pnr_${row.id}`, `PNR for ticket ${i + 1}`, "pnr")} value="" disabled={busy || !!saved} />
        <ReferenceInput field={referenceField(`airline_${row.id}`, `Airline for ticket ${i + 1}`, "airlines")} value={allocation?.airlineId || ""} disabled={busy || !!saved} />
        {[['sector','Sector'],['flight','Flight number'],['cabin','Cabin'],['baggage','Baggage']].map(([name,label]) => <label key={name}>{label}<input name={`${name}_${row.id}`} className={control} maxLength={300} /></label>)}
        <label>GDS<select name={`gds_${row.id}`} className={control}><option value="">Not recorded</option>{ticketGds.map(value => <option key={value} value={value}>{value}</option>)}</select></label><label>Sector type<select name={`sectorType_${row.id}`} className={control}><option value="">Not recorded</option>{ticketSectorTypes.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <label>Departure (UTC)<input name={`departure_${row.id}`} type="datetime-local" className={control} /></label><label>Final arrival (UTC)<input name={`arrival_${row.id}`} type="datetime-local" className={control} /></label>
        {[['fare','Fare component (PKR)'],['tax','Tax component (PKR)'],['discount','Discount (PKR)']].map(([name,label]) => <label key={name}>{label}<input name={`${name}_${row.id}`} disabled={!!row.ticketPricing} inputMode="decimal" className={control} /></label>)}
        <label className="flex gap-2"><input type="checkbox" checked={!!row.ticketPricing} onChange={event => changeDetailed(row.id, event.target.checked ? emptyTicketPricing() : undefined)} />Detailed reviewed fare, charges and commissions</label>
        {row.ticketPricing && <TicketPricingFields value={row.ticketPricing} onChange={value => changeDetailed(row.id, value)} buyingCurrency={row.quotation?.buying.currency || "PKR"} sellingCurrency={row.quotation?.selling.currency || "PKR"} />}
        <label className="flex gap-2"><input type="checkbox" checked={!!row.quotation} disabled={!!row.ticketPricing} onChange={e => changeQuotation(row.id, e.target.checked ? { buying: { currency: "PKR", amount: row.cost, roe: "1" }, selling: { currency: "PKR", amount: row.net, roe: "1" } } : undefined)} />Separate quotation currencies and ROE</label>
        {row.quotation && <QuotationCurrencyFields label={`Ticket ${i + 1}`} value={row.quotation} readOnlyAmounts={!!row.ticketPricing} onChange={value => changeQuotation(row.id, value)} />}
        <label>Customer final selling (PKR)<input className={control} inputMode="decimal" required readOnly={!!row.quotation} value={row.net} onChange={e => change(row.id, "net", e.target.value)} /></label><label>Supplier final buying (PKR)<input className={control} inputMode="decimal" required readOnly={!!row.quotation} value={row.cost} onChange={e => change(row.id, "cost", e.target.value)} /></label>
        <fieldset className="space-y-3 sm:col-span-2 xl:col-span-3"><legend>Flight itinerary for ticket {i + 1}</legend>
          {row.flights.map((leg, index) => <fieldset key={leg.id} className="grid gap-3 rounded border border-line p-3 sm:grid-cols-2 xl:grid-cols-3"><legend>Flight {index + 1}</legend>
            <label>Flight number<input name={`leg_${row.id}_${leg.id}_number`} defaultValue={leg.snapshot?.flightNumber} readOnly={!!leg.snapshot} className={control} maxLength={40} required /></label>
            <label>From airport code<input name={`leg_${row.id}_${leg.id}_from`} defaultValue={leg.snapshot?.from} readOnly={!!leg.snapshot} className={control} pattern="[A-Za-z0-9]{2,8}" maxLength={8} required /></label>
            <label>To airport code<input name={`leg_${row.id}_${leg.id}_to`} defaultValue={leg.snapshot?.to} readOnly={!!leg.snapshot} className={control} pattern="[A-Za-z0-9]{2,8}" maxLength={8} required /></label>
            <label>Flight departure (UTC)<input name={`leg_${row.id}_${leg.id}_departure`} defaultValue={leg.snapshot?.departureAt.slice(0, -1)} readOnly={!!leg.snapshot} type="datetime-local" step="any" className={control} required /></label>
            <label>Flight arrival (UTC)<input name={`leg_${row.id}_${leg.id}_arrival`} defaultValue={leg.snapshot?.arrivalAt.slice(0, -1)} readOnly={!!leg.snapshot} type="datetime-local" step="any" className={control} required /></label>
            <button type="button" className={button} disabled={!!allocation?.flights.length} onClick={() => setRows(old => old.map(r => r.id === row.id ? { ...r, flights: r.flights.filter(f => f.id !== leg.id) } : r))}>Remove flight {index + 1} from ticket {i + 1}</button>
          </fieldset>)}
          <button type="button" className={button} disabled={!!allocation?.flights.length || row.flights.length >= 20} onClick={() => { const id = flightSerial.current++; setRows(old => old.map(r => r.id === row.id ? { ...r, flights: [...r.flights, { id }] } : r)); }}>Add flight to ticket {i + 1}</button>
        </fieldset>
        <button type="button" className={button} disabled={rows.length <= 1} onClick={() => setRows(old => old.filter(r => r.id !== row.id))}>Remove ticket {i + 1}</button>
      </fieldset>)}
      <button className={button} type="button" disabled={rows.length >= Math.min(25, allocation?.available ?? 25)} onClick={() => setRows(old => [...old, { id: serial.current++, net: "", cost: "", flights: allocation?.flights.map((snapshot, id) => ({ id, snapshot })) || [] }])}>Add ticket</button>
      <label className="block">Notes<textarea name="notes" className={control} maxLength={2000} /></label>
      <p aria-live="polite">{valid ? `Total selling ${formatMoneyCents(selling)} · Total buying ${formatMoneyCents(buying)} · Difference ${formatMoneyCents(selling - buying)}` : "Complete every buying/selling amount with up to two decimal places."}</p>
      <label className="flex gap-2"><input name="review" value="yes" type="checkbox" required />I reviewed every ticket, branch, customer, supplier and final amount and authorize issuance.</label>
      <button className={button} disabled={!valid}>Issue ticket voucher</button>
    </fieldset></form></section>;
}
