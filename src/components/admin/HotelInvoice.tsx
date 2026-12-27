"use client";

import { useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { HotelRoomGuests } from "./HotelRoomGuests";
import { hotelRoomGuestPayload } from "@/lib/hotel-guests";
import { ReferenceInput } from "./ManagementWorkspace";
import { InvoiceContextFields } from "./InvoiceContextFields";
import { SavedInvoiceReferences } from "./SavedInvoiceReferences";
import { InvoiceReceivings } from "./InvoiceReceivings";
import { invoiceContextPayload } from "@/lib/invoice-context";
import { canonicalMoney } from "@/lib/staff-management";
import { moneyCents, formatMoneyCents } from "@/lib/accounting-money";
import { receiptRetryKey, savedReceiptRetryKey, clearReceiptRetry } from "@/lib/receipt-retry";
import { QuotationCurrencyFields } from "./QuotationCurrencyFields";
import { hotelNightlyPricing, readHotelNightlyPricing, type HotelNightlyPricing } from "../../../backend/packages/config/hotel-nightly-pricing.cjs";
import type { ForeignPricingInput } from "../../../backend/packages/config/foreign-pricing.cjs";

type Row = { id: number; checkIn: string; nights: string; rooms: string; buying: string; selling: string; quotation?: ForeignPricingInput };
type Saved = { id: string; bookingNumber: string; quotations: { index: number; nights: number; rooms: number; pricing: HotelNightlyPricing }[] };
const control = "w-full rounded border border-line bg-white px-3 py-2";
const button = "rounded border border-line bg-white px-4 py-2 disabled:opacity-50";
const reference = (name: string, label: string, resource: string, required = false) => ({ name, label, reference: resource, required, nullable: !required, type: "String" });
const subscribe = (changed: () => void) => { window.addEventListener("storage", changed); return () => window.removeEventListener("storage", changed); };
const freshRow = (id: number): Row => ({ id, checkIn: "", nights: "1", rooms: "1", buying: "", selling: "" });
function requiresSupplier(amount: string) { try { return moneyCents(amount) > BigInt(0); } catch { return true; } }
function checkOut(row: Row) {
  const date = new Date(row.checkIn + "T00:00:00.000Z");
  if (!Number.isFinite(date.getTime()) || !/^\d{1,3}$/.test(row.nights) || Number(row.nights) < 1 || Number(row.nights) > 366) return "";
  date.setUTCDate(date.getUTCDate() + Number(row.nights));
  return date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 10) : "";
}
function verified(raw: unknown): Saved {
  const row = raw as Saved;
  if (!row || typeof row.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(row.id) || typeof row.bookingNumber !== "string") throw new Error("Invoice confirmation could not be verified. Check saved submission.");
  const snapshot = (raw as { invoiceForeignPricing?: { cost: string; net: string; rows: { nights: number; rooms: number; buyingPerNight: string; sellingPerNight: string; nightlyPricing?: unknown }[] }; cost?: string; net?: string });
  const quotations: Saved["quotations"] = [];
  if (snapshot.invoiceForeignPricing) {
    let cost = BigInt(0), net = BigInt(0);
    if (!Array.isArray(snapshot.invoiceForeignPricing.rows) || snapshot.invoiceForeignPricing.rows.length > 20) throw new Error("Saved hotel quotations need review.");
    for (const [index, stay] of snapshot.invoiceForeignPricing.rows.entries()) {
      if (!Number.isInteger(stay.nights) || stay.nights < 1 || stay.nights > 366 || !Number.isInteger(stay.rooms) || stay.rooms < 1 || stay.rooms > 20) throw new Error("Saved hotel quotation quantities need review.");
      if (stay.nightlyPricing) {
        const pricing = readHotelNightlyPricing(stay.nightlyPricing, stay.nights, stay.rooms);
        if (pricing.nightly.buying.amount !== stay.buyingPerNight || pricing.nightly.selling.amount !== stay.sellingPerNight) throw new Error("Saved hotel quotation rates need review.");
        cost += moneyCents(pricing.quotation.buying.baseAmount); net += moneyCents(pricing.quotation.selling.baseAmount); quotations.push({ index, nights: stay.nights, rooms: stay.rooms, pricing });
      } else { cost += moneyCents(stay.buyingPerNight) * BigInt(stay.nights * stay.rooms); net += moneyCents(stay.sellingPerNight) * BigInt(stay.nights * stay.rooms); }
    }
    if (!quotations.length || cost !== moneyCents(snapshot.invoiceForeignPricing.cost) || net !== moneyCents(snapshot.invoiceForeignPricing.net) || cost !== moneyCents(String(snapshot.cost)) || net !== moneyCents(String(snapshot.net))) throw new Error("Saved hotel quotation totals need review.");
  }
  return { id: row.id, bookingNumber: row.bookingNumber, quotations };
}
export function HotelInvoice({ username }: { username: string }) {
  const [revision, setRevision] = useState(0);
  return <HotelForm key={revision} username={username} fresh={() => setRevision(value => value + 1)} />;
}
function HotelForm({ username, fresh }: { username: string; fresh: () => void }) {
  const [rows, setRows] = useState<Row[]>([freshRow(0)]), serial = useRef(1), pending = useRef(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState<Saved | null>(null);
  const scope = `hotel-invoice:${username}`;
  const savedKey = useSyncExternalStore(subscribe, () => { try { return savedReceiptRetryKey(localStorage, scope) || ""; } catch { return "!unavailable"; } }, () => "!loading");
  const blocked = savedKey.startsWith("!");
  let buying = BigInt(0), selling = BigInt(0), valid = true, roomCount = 0;
  try {
    for (const row of rows) {
      if (!/^\d{1,3}$/.test(row.nights) || Number(row.nights) < 1 || Number(row.nights) > 366 || !/^\d{1,2}$/.test(row.rooms) || Number(row.rooms) < 1 || Number(row.rooms) > 20 || (!row.quotation && (!row.buying || !row.selling))) { valid = false; continue; }
      const units = BigInt(row.nights) * BigInt(row.rooms); roomCount += Number(row.rooms);
      if (row.quotation) { const quote = hotelNightlyPricing(row.quotation, Number(row.nights), Number(row.rooms)); buying += moneyCents(quote.quotation.buying.baseAmount); selling += moneyCents(quote.quotation.selling.baseAmount); }
      else { buying += moneyCents(row.buying) * units; selling += moneyCents(row.selling) * units; }
    }
    if (roomCount > 100 || buying > BigInt("100000000000000") || selling > BigInt("100000000000000")) valid = false;
  } catch { valid = false; }
  const change = (id: number, field: keyof Omit<Row, "id" | "quotation">, value: string) => setRows(old => old.map(row => row.id === id ? { ...row, [field]: value } : row));
  const changeQuotation = (id: number, quotation?: ForeignPricingInput) => setRows(old => old.map(row => row.id === id ? { ...row, quotation } : row));
  async function recover() {
    if (pending.current) return; pending.current = true; setBusy(true); setError("");
    try {
      const key = savedReceiptRetryKey(localStorage, scope); if (!key) throw new Error("No pending hotel invoice is saved in this browser.");
      const response = await fetch(`/api/v1/hotel-reservations/invoices/submission/${encodeURIComponent(key)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Invoice remains unconfirmed. Preserve and retry its original details.");
      setSaved(verified(await response.json())); clearReceiptRetry(localStorage, scope);
    } catch (e) { setError(e instanceof Error ? e.message : "Invoice recovery is unavailable."); }
    finally { pending.current = false; setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (pending.current || busy || saved || blocked || !valid) return;
    const data = new FormData(event.currentTarget); if (data.get("review") !== "yes") return;
    pending.current = true; setBusy(true); setError("");
    try {
      const text = (name: string) => String(data.get(name) || "");
      const payload = { context: invoiceContextPayload(data), date: text("date"), branchId: text("branchId") || undefined, customerId: text("customerId"), notes: text("notes"), stays: rows.map(row => { const roomPassengers = hotelRoomGuestPayload(data, row.id, Number(row.rooms), Number(text(`occupancy_${row.id}`))); return { ...(roomPassengers ? { roomPassengers } : {}), hotelId: text(`hotel_${row.id}`), supplierId: text(`supplier_${row.id}`) || undefined, roomTypeId: text(`roomType_${row.id}`) || undefined, checkIn: text(`checkin_${row.id}`), nights: Number(row.nights), rooms: Number(row.rooms), occupancy: Number(text(`occupancy_${row.id}`)), ...(row.quotation ? { foreignNightlyPricing: row.quotation } : { buyingPerNight: canonicalMoney(row.buying), sellingPerNight: canonicalMoney(row.selling) }), confirmationNo: text(`confirmation_${row.id}`) || undefined, mealPlan: text(`meal_${row.id}`) || undefined, roomView: text(`view_${row.id}`) || undefined, adultsPerRoom: text(`adults_${row.id}`) === "" ? undefined : Number(text(`adults_${row.id}`)), childrenPerRoom: text(`children_${row.id}`) === "" ? undefined : Number(text(`children_${row.id}`)), cancellationDeadline: text(`deadline_${row.id}`) ? text(`deadline_${row.id}`) + ":00.000Z" : undefined }; }) };
      const key = await receiptRetryKey(localStorage, scope, payload);
      const response = await fetch("/api/v1/hotel-reservations/invoices", { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(35000) });
      if ([400, 404].includes(response.status)) { clearReceiptRetry(localStorage, scope); throw new Error("Invoice rejected without saving. Check dates, hotel/room links, suppliers, branch and amounts."); }
      if (!response.ok) throw new Error("Invoice was not confirmed. Check saved submission before starting another.");
      setSaved(verified(await response.json())); clearReceiptRetry(localStorage, scope);
    } catch (e) { setError(e instanceof Error && /receipt/i.test(e.message) ? "An earlier hotel invoice needs its original details or saved-submission review." : e instanceof Error ? e.message : "Invoice was not confirmed."); }
    finally { pending.current = false; setBusy(false); }
  }
  return <section className="space-y-4"><header><h1>Hotel invoice</h1><p>Enter PKR nightly prices or independent buying/selling quotation currencies and ROE. Quoted totals = native nightly rate × nights × rooms, converted once per hotel row. Check-out is calculated from check-in and nights, in UTC. Save unpaid, then record receipts against the saved booking.</p></header>
    {error && <p role="alert">{error}</p>}{savedKey === "!unavailable" && <p role="alert">Submission recovery is unavailable. Review hotel history before posting.</p>}
    {!saved && <button type="button" className={button} disabled={busy || blocked} onClick={() => void recover()}>Check saved submission</button>}
    {saved && <div className="space-y-3 rounded border border-line bg-white p-4"><p role="status">Hotel invoice {saved.bookingNumber} confirmed.</p><Link className="mr-4 underline" href={`/admin/manage/hotel-bookings?record=${encodeURIComponent(saved.id)}`}>Review saved hotel invoice</Link><button type="button" className={button} onClick={fresh}>Start another invoice</button></div>}
    {saved && saved.quotations.map(row => <details key={row.index}><summary>Original hotel {row.index + 1}: {row.nights} nights, {row.rooms} rooms</summary>{(["buying", "selling"] as const).map(side => <p key={side}>{side}: {row.pricing.nightly[side].currency} {row.pricing.nightly[side].amount} per room/night; total {row.pricing.quotation[side].amount} × ROE {row.pricing.quotation[side].roe} = PKR {row.pricing.quotation[side].baseAmount}</p>)}</details>)}
    {saved && <InvoiceReceivings key={saved.id} source="hotelBookingId" sourceId={saved.id} reference={saved.bookingNumber} username={username} />}
    <form onSubmit={submit}><InvoiceContextFields disabled={busy || !!saved} />{saved && <SavedInvoiceReferences kind={"HOTEL"} sourceId={saved.id} />}<fieldset disabled={busy || !!saved || blocked} className="space-y-4"><legend className="sr-only">Hotel invoice details</legend>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3"><label>Entry date (UTC)<input name="date" type="date" className={control} required /></label><ReferenceInput field={reference("customerId", "Customer", "customers", true)} value="" disabled={busy || !!saved} /><ReferenceInput field={reference("branchId", "Branch (default if blank)", "branches")} value="" disabled={busy || !!saved} /></div>
      {rows.map((row, i) => <fieldset key={row.id} className="grid gap-3 rounded border border-line bg-white p-4 sm:grid-cols-2 xl:grid-cols-3"><legend>Hotel {i + 1}</legend>
        <ReferenceInput field={reference(`hotel_${row.id}`, `Hotel for row ${i + 1}`, "hotels", true)} value="" disabled={busy || !!saved} /><ReferenceInput field={reference(`supplier_${row.id}`, `Supplier for row ${i + 1}`, "suppliers", requiresSupplier(row.quotation?.buying.amount ?? row.buying))} value="" disabled={busy || !!saved} /><ReferenceInput field={reference(`roomType_${row.id}`, `Room type for row ${i + 1}`, "hotel-rooms")} value="" disabled={busy || !!saved} />
        <label>Check-in (UTC)<input name={`checkin_${row.id}`} type="date" className={control} required value={row.checkIn} onChange={e => change(row.id, "checkIn", e.target.value)} /></label><label>Check-out (UTC)<input type="date" className={control} readOnly value={checkOut(row)} /></label>
        <label>Nights<input className={control} type="number" min={1} max={366} step={1} required value={row.nights} onChange={e => change(row.id, "nights", e.target.value)} /></label><label>Rooms<input className={control} type="number" min={1} max={20} step={1} required value={row.rooms} onChange={e => change(row.id, "rooms", e.target.value)} /></label>
        <label>Occupancy per room<input name={`occupancy_${row.id}`} className={control} type="number" min={1} max={20} step={1} required defaultValue="2" /></label><label>Confirmation number<input name={`confirmation_${row.id}`} className={control} maxLength={100} /></label>
        <label>Meal plan<input name={`meal_${row.id}`} className={control} maxLength={100} /></label><label>Room view<input name={`view_${row.id}`} className={control} maxLength={100} /></label>
        <label>Adults per room (optional)<input name={`adults_${row.id}`} className={control} type="number" min={0} max={20} step={1} /></label><label>Children per room (optional)<input name={`children_${row.id}`} className={control} type="number" min={0} max={20} step={1} /></label>
        <p className="text-sm text-muted sm:col-span-2 xl:col-span-3">Complete both guest counts if known. Their total must fit the occupancy per room.</p>
        <label>Stated cancellation deadline (UTC)<input name={`deadline_${row.id}`} className={control} type="datetime-local" step={60} /></label>
        <label className="flex gap-2"><input type="checkbox" checked={!!row.quotation} onChange={e => changeQuotation(row.id, e.target.checked ? { buying: { currency: "PKR", amount: row.buying, roe: "1" }, selling: { currency: "PKR", amount: row.selling, roe: "1" } } : undefined)} />Nightly quotation currencies and ROE</label>
        {row.quotation ? <><QuotationCurrencyFields label={`Hotel ${i + 1} nightly`} value={row.quotation} onChange={value => changeQuotation(row.id, value)} /><p>Nightly amounts multiply by nights and rooms before conversion. Receipts and settlement remain PKR.</p></> : <><label>Buying per room per night (PKR)<input className={control} inputMode="decimal" required value={row.buying} onChange={e => change(row.id, "buying", e.target.value)} /></label><label>Selling per room per night (PKR)<input className={control} inputMode="decimal" required value={row.selling} onChange={e => change(row.id, "selling", e.target.value)} /></label></>}
        <HotelRoomGuests stay={row.id} hotelRow={i + 1} rooms={row.rooms} disabled={busy || !!saved} />
        <button type="button" className={button} disabled={rows.length === 1} onClick={() => setRows(old => old.filter(item => item.id !== row.id))}>Remove hotel {i + 1}</button>
      </fieldset>)}
      <button type="button" className={button} disabled={rows.length >= 20} onClick={() => setRows(old => [...old, freshRow(serial.current++)])}>Add hotel</button>
      <label className="block">Remarks<textarea name="notes" className={control} maxLength={2000} /></label>
      <dl className="grid gap-3 sm:grid-cols-3"><div><dt>Total buying (PKR)</dt><dd>{valid ? formatMoneyCents(buying) : "—"}</dd></div><div><dt>Total selling (PKR)</dt><dd>{valid ? formatMoneyCents(selling) : "—"}</dd></div><div><dt>Profit / loss (PKR)</dt><dd>{valid ? formatMoneyCents(selling - buying) : "—"}</dd></div></dl>
      <label className="block"><input name="review" type="checkbox" value="yes" required /> I reviewed the customer, hotels, dates, room quantities and nightly rates.</label><button type="submit" className={button} disabled={!valid}>Save hotel invoice</button>
    </fieldset></form>
  </section>;
}
