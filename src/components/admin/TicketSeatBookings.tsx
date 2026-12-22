"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ReferenceInput } from "./ManagementWorkspace";
import { clearReceiptRetry, receiptRetryKey, savedReceiptRetryKey } from "@/lib/receipt-retry";

type Booking = { _count?: { tickets: number }; id: string; bookingNumber: string; seats: number; status: string; group: { groupNumber: string }; customer: { fullName: string } };
type Availability = { groupNumber: string; totalSeats: number; reservedSeats: number; availableSeats: number | null; status: string; needsReconciliation: boolean };
type HistoryFilters = { dateFrom?: string; dateTo?: string; sector?: string; status?: string };
const control = "rounded border border-line bg-white px-3 py-2";
function booking(value: Booking) {
  if (!value || typeof value.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value.id) || typeof value.bookingNumber !== "string" || !["HELD", "BOOKED", "RELEASED"].includes(value.status) || !Number.isSafeInteger(value.seats) || !value.group || !value.customer) throw new Error("Booking response could not be verified. Check saved submission.");
  return value;
}
async function read(response: Response) {
  if (!response.ok) throw new Error(response.status === 401 ? "Sign in again to continue." : response.status === 403 ? "Your account does not have permission for this action." : "Request was not confirmed. Reload availability or check the saved submission before retrying.");
  return response.json();
}

export function TicketSeatBookings({ username, canCreate, canEdit, canReturnRefunded = false }: { username: string; canCreate: boolean; canEdit: boolean; canReturnRefunded?: boolean }) {
  const scope = `ticket-seat-booking:${username}`, formRef = useRef<HTMLFormElement>(null), posting = useRef(false);
  const activeFilters = useRef<HistoryFilters>({}), historyRequest = useRef(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState<Booking | null>(null);
  const [returnBooking, setReturnBooking] = useState<Booking | null>(null);
  const [rows, setRows] = useState<Booking[]>([]), [page, setPage] = useState(1), [total, setTotal] = useState(0), [availability, setAvailability] = useState<Availability | null>(null);
  const load = useCallback(async (next = 1) => {
    const request = ++historyRequest.current;
    const params = new URLSearchParams({ ...activeFilters.current, page: String(next) });
    const result = await read(await fetch(`/api/v1/workflows/ticket-seat-bookings?${params}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) }));
    if (request !== historyRequest.current) return;
    if (!Array.isArray(result.rows) || !Number.isSafeInteger(result.total)) throw new Error("Booking history is unavailable.");
    setRows(result.rows.map(booking)); setPage(next); setTotal(result.total);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const request = ++historyRequest.current;
    void fetch("/api/v1/workflows/ticket-seat-bookings?page=1", { cache: "no-store", redirect: "error", signal: controller.signal })
      .then(read).then(result => {
        if (request !== historyRequest.current || controller.signal.aborted) return;
        if (!Array.isArray(result.rows) || !Number.isSafeInteger(result.total)) throw new Error("Invalid history");
        setRows(result.rows.map(booking)); setTotal(result.total);
      }).catch(() => { if (!controller.signal.aborted && request === historyRequest.current) setError("Booking history is unavailable. Retry history."); });
    return () => controller.abort();
  }, []);

  async function filterHistory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    const data = new FormData(event.currentTarget), dateFrom = String(data.get("dateFrom") || ""), dateTo = String(data.get("dateTo") || "");
    if (!!dateFrom !== !!dateTo || (dateFrom && dateFrom > dateTo)) { setError("Select both creation dates in order."); return; }
    activeFilters.current = { dateFrom, dateTo, sector: String(data.get("sector") || "").trim(), status: String(data.get("status") || "") };
    setBusy(true); setError("");
    try { await load(1); } catch { setRows([]); setTotal(0); setPage(1); setError("History filters could not be applied. Use a UTC range of at most 366 days."); } finally { setBusy(false); }
  }

  async function checkAvailability() {
    const form = formRef.current;
    if (!form) return;
    const groupId = String(new FormData(form).get("groupId") || "");
    if (!groupId) { setError("Select a group first."); return; }
    setBusy(true); setError(""); setAvailability(null);
    try { setAvailability(await read(await fetch(`/api/v1/workflows/ticket-seat-groups/${encodeURIComponent(groupId)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) }))); }
    catch (e) { setError(e instanceof Error ? e.message : "Availability is unavailable."); } finally { setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || posting.current || saved || !canCreate) return;
    const data = new FormData(event.currentTarget);
    const text = (field: string) => String(data.get(field) || "");
    const payload = { groupId: text("groupId"), customerId: text("customerId"), branchId: text("branchId") || undefined, seats: Number(text("seats")), notes: text("notes") };
    if (!Number.isSafeInteger(payload.seats) || payload.seats < 1 || payload.seats > 1000 || text("review") !== "yes") { setError("Review the reservation and enter 1–1000 whole seats."); return; }
    posting.current = true; setBusy(true); setError("");
    try {
      let key: string;
      try { key = await receiptRetryKey(localStorage, scope, payload); } catch { throw new Error("An earlier reservation is unconfirmed. Check saved submission or retry its original details."); }
      const response = await fetch("/api/v1/workflows/ticket-seat-bookings", { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(30000) });
      if ([400, 404].includes(response.status)) { clearReceiptRetry(localStorage, scope); throw new Error("Reservation rejected. Check the group, branch, customer and seat quantity."); }
      setSaved(booking(await read(response))); clearReceiptRetry(localStorage, scope); setAvailability(null); await load(1);
    } catch (e) { setError(e instanceof Error ? e.message : "Reservation was not confirmed. Check saved submission before retrying."); }
    finally { posting.current = false; setBusy(false); }
  }
  async function recover() {
    setBusy(true); setError("");
    try {
      const key = savedReceiptRetryKey(localStorage, scope);
      if (!key) throw new Error("No pending reservation is saved in this browser.");
      const result = await read(await fetch(`/api/v1/workflows/ticket-seat-bookings/submission/${encodeURIComponent(key)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) }));
      setSaved(booking(result)); clearReceiptRetry(localStorage, scope); await load(1);
    } catch (e) { setError(e instanceof Error ? e.message : "Recovery is unavailable. Keep the original reservation details."); }
    finally { setBusy(false); }
  }
  async function change(row: Booking, action: "confirm" | "release") {
    if (busy || posting.current || !canEdit) return;
    posting.current = true; setBusy(true); setError("");
    try {
      const result = booking(await read(await fetch(`/api/v1/workflows/ticket-seat-bookings/${encodeURIComponent(row.id)}/${action}`, { method: "POST", cache: "no-store", redirect: "error", headers: { "Idempotency-Key": crypto.randomUUID() }, signal: AbortSignal.timeout(30000) })));
      if (saved?.id === result.id) setSaved(result);
      setAvailability(null); await load(page);
    } catch (e) { setError(e instanceof Error ? e.message : "Booking change was not confirmed. Reload history before retrying."); }
    finally { posting.current = false; setBusy(false); }
  }
  async function returnRefunded(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!returnBooking || busy || posting.current || !canReturnRefunded) return;
    const row = returnBooking, data = new FormData(event.currentTarget);
    const payload = { reviewed: data.get("reviewed") === "yes", inventoryReturnReference: String(data.get("inventoryReturnReference") || "").trim() };
    if (!payload.reviewed || !payload.inventoryReturnReference) { setError("Review all ticket refunds and the inventory return reference."); return; }
    const retryScope = `refunded-seat-return:${username}:${row.id}`;
    posting.current = true; setBusy(true); setError("");
    try {
      const key = await receiptRetryKey(localStorage, retryScope, payload);
      const response = await fetch(`/api/v1/workflows/ticket-seat-bookings/${encodeURIComponent(row.id)}/return-refunded`, { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(130000) });
      if ([400, 403, 404].includes(response.status)) clearReceiptRetry(localStorage, retryScope);
      const result = booking(await read(response));
      if (result.id !== row.id || result.status !== "RELEASED") throw new Error("Seat return was not confirmed; retry the original reference.");
      clearReceiptRetry(localStorage, retryScope);
      if (saved?.id === result.id) setSaved(result);
      setReturnBooking(null); setAvailability(null); await load(page);
    } catch { setError("Seat return was not confirmed. Every issued ticket must have a verified refund or cancellation. Reload history, or retry with the original return reference."); }
    finally { posting.current = false; setBusy(false); }
  }
  return <section className="space-y-4">
    <header><h1>Group seat bookings</h1><p className="text-muted">Hold available seats, confirm a reservation or release its seats. Holds remain until manually released. Ticket issuance, supplier confirmation and payment are separate.</p><Link className="underline" href="/admin/manage/ticket-groups">Manage group inventory</Link></header>
    {error && <p role="alert">{error}</p>}
    {returnBooking && canReturnRefunded && <form key={returnBooking.id} onSubmit={returnRefunded} className="space-y-3 rounded border border-line bg-white p-4">
      <h2>Return group seats: {returnBooking.bookingNumber}</h2>
      <p>This returns all {returnBooking.seats} seats to local inventory only after every issued ticket has a verified refund or cancellation. It does not send a cancellation to the airline or move money.</p>
      <fieldset disabled={busy} className="space-y-3">
        <label className="grid gap-1">Inventory return reference<input name="inventoryReturnReference" maxLength={200} required className={control} /></label>
        <label className="flex gap-2"><input name="reviewed" value="yes" type="checkbox" required />I checked every ticket refund or cancellation and the supplier&apos;s returned inventory.</label>
        <button className={control}>Return group seats</button>{" "}<button type="button" className={control} onClick={() => setReturnBooking(null)}>Close</button>
      </fieldset>
    </form>}
    {saved && <div role="status" className="rounded border border-line p-4">Saved {saved.bookingNumber}: {saved.seats} seats · {saved.status}. <button className={control} disabled={busy} onClick={() => { setSaved(null); formRef.current?.reset(); setAvailability(null); }}>New reservation</button></div>}
    {canCreate && <form ref={formRef} onSubmit={submit} className="space-y-4 rounded border border-line bg-white p-4">
      <fieldset disabled={busy || !!saved} className="grid gap-3 md:grid-cols-2">
        <ReferenceInput field={{ name: "groupId", label: "Ticket group", reference: "ticket-groups", type: "String", required: true, nullable: false }} value="" disabled={busy || !!saved} />
        <ReferenceInput field={{ name: "customerId", label: "Customer", reference: "customers", type: "String", required: true, nullable: false }} value="" disabled={busy || !!saved} />
        <ReferenceInput field={{ name: "branchId", label: "Branch (default if blank)", reference: "branches", type: "String", required: false, nullable: true }} value="" disabled={busy || !!saved} />
        <label className="grid gap-1">Seats<input name="seats" type="number" min="1" max="1000" step="1" defaultValue="1" required className={control} /></label>
        <label className="grid gap-1 md:col-span-2">Notes<input name="notes" maxLength={2000} className={control} /></label>
        <label className="flex gap-2 md:col-span-2"><input name="review" type="checkbox" value="yes" required />I reviewed the customer, group and seat quantity.</label>
      </fieldset>
      <div className="flex flex-wrap gap-3"><button type="button" className={control} disabled={busy || !!saved} onClick={() => void checkAvailability()}>Check availability</button><button className={control} disabled={busy || !!saved}>Hold seats</button><button type="button" className={control} disabled={busy} onClick={() => void recover()}>Check saved submission</button></div>
      {availability && <p role="status">{availability.groupNumber} · {availability.status} · Capacity {availability.totalSeats} · Reserved {availability.reservedSeats} · Available {availability.availableSeats ?? "Needs reconciliation"}. Availability is checked again when saving.</p>}
    </form>}
    <div className="flex flex-wrap items-center justify-between gap-3"><h2>Booking history</h2><button className={control} disabled={busy} onClick={() => void load(page).catch(() => setError("History is unavailable."))}>Reload history</button></div>
    <form onSubmit={filterHistory} className="grid gap-3 rounded border border-line bg-white p-4 md:grid-cols-2">
      <label className="grid gap-1">Created from (UTC)<input className={control} name="dateFrom" type="date" disabled={busy} /></label>
      <label className="grid gap-1">Created to (UTC)<input className={control} name="dateTo" type="date" disabled={busy} /></label>
      <label className="grid gap-1">Sector contains<input className={control} name="sector" maxLength={80} disabled={busy} /></label>
      <label className="grid gap-1">Booking status<select className={control} name="status" disabled={busy}><option value="">All statuses</option><option value="HELD">Held</option><option value="BOOKED">Booked</option><option value="RELEASED">Released</option></select></label>
      <p className="text-sm text-muted md:col-span-2">Dates filter booking creation, not flight departure. Leave both dates blank for all recorded dates; otherwise use up to 366 days.</p>
      <button className={control} disabled={busy}>Apply history filters</button>
    </form>
    {!rows.length ? <p>No seat bookings in your permitted branches.</p> : <div className="overflow-x-auto rounded border border-line"><table className="w-full text-left text-sm"><caption className="sr-only">Group seat booking history</caption><thead><tr>{["Booking", "Group", "Customer", "Seats", "Status", "Actions"].map(label => <th className="p-3" key={label}>{label}</th>)}</tr></thead><tbody>{rows.map(row => <tr className="border-t border-line" key={row.id}><td className="p-3">{row.bookingNumber}</td><td className="p-3">{row.group.groupNumber}</td><td className="p-3">{row.customer.fullName}</td><td className="p-3">{row.seats} ({row._count?.tickets || 0} issued)</td><td className="p-3">{row.status}</td><td className="p-3"><div className="flex flex-wrap gap-2"><a className={control} href={`/api/v1/pdf/ticket-seat-booking/${encodeURIComponent(row.id)}`} target="_blank" rel="noreferrer" aria-label={`Seat record PDF ${row.bookingNumber}`}>Seat record PDF</a>{canCreate && row.status === "BOOKED" && (row._count?.tickets || 0) < row.seats && <a className={control} href={`/admin/ticket-vouchers?seatBookingId=${encodeURIComponent(row.id)}`}>Issue tickets</a>}{canEdit && row.status === "HELD" && <button className={control} disabled={busy} onClick={() => void change(row, "confirm")}>Confirm</button>}{canEdit && row.status !== "RELEASED" && <button className={control} disabled={busy || !!row._count?.tickets} onClick={() => void change(row, "release")}>Release seats</button>}{canReturnRefunded && row.status === "BOOKED" && !!row._count?.tickets && <button className={control} disabled={busy} onClick={() => { setReturnBooking(row); setError(""); }}>Return refunded seats</button>}</div></td></tr>)}</tbody></table></div>}
    <nav aria-label="Booking pages" className="flex flex-wrap items-center gap-3"><button className={control} disabled={busy || page === 1} onClick={() => void load(page - 1).catch(() => setError("History is unavailable."))}>Previous</button><span>Page {page} · {total} bookings</span><button className={control} disabled={busy || page * 25 >= total} onClick={() => void load(page + 1).catch(() => setError("History is unavailable."))}>Next</button></nav>
  </section>;
}
