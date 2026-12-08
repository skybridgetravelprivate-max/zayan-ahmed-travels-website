"use client";
import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ReferenceInput } from "./ManagementWorkspace";
import { FlightItineraryFields, type EditableFlight } from "./FlightItineraryFields";
import { flightItineraryPayload } from "@/lib/flight-itinerary";
import { clearReceiptRetry, receiptRetryKey, savedReceiptRetryKey } from "@/lib/receipt-retry";

type Itinerary = { id: string; groupNumber: string; revision: number; flights: EditableFlight[] };
function verified(value: Itinerary, id: string) {
  if (!value || value.id !== id || typeof value.groupNumber !== "string" || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.flights) || value.flights.length > 20 || value.flights.some(row => !row || [row.flightNumber, row.from, row.to, row.departureAt, row.arrivalAt].some(text => typeof text !== "string"))) throw new Error("Itinerary response could not be verified. Load the saved itinerary.");
  return value;
}
export function TicketGroupItinerary({ username, groupId, canEdit }: { username: string; groupId: string; canEdit: boolean }) {
  const [record, setRecord] = useState<Itinerary | null>(null), [formKey, setFormKey] = useState(0), [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const posting = useRef(false), button = "rounded border border-line bg-white px-4 py-2 disabled:opacity-50";
  const scope = (id: string) => `group-itinerary:${username}:${id}`;
  function accept(value: Itinerary, id: string) { setRecord(verified(value, id)); setFormKey(key => key + 1); }
  function clearOwn(id: string, key: string) { if (savedReceiptRetryKey(localStorage, scope(id)) === key) clearReceiptRetry(localStorage, scope(id)); }
  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || posting.current) return;
    const id = String(new FormData(event.currentTarget).get("groupId") || "");
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) { setMessage("Select a group."); return; }
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/v1/workflows/ticket-seat-groups/${encodeURIComponent(id)}/itinerary`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Itinerary is unavailable. Check the group and your viewing permission.");
      accept(await response.json(), id);
    } catch (e) { setRecord(null); setMessage(e instanceof Error ? e.message : "Itinerary is unavailable."); } finally { setBusy(false); }
  }
  async function recover() {
    if (!record || busy || posting.current) return;
    setBusy(true); setMessage("");
    try {
      const key = savedReceiptRetryKey(localStorage, scope(record.id));
      if (!key) throw new Error("No pending itinerary is saved in this browser.");
      const response = await fetch(`/api/v1/workflows/ticket-seat-groups/${encodeURIComponent(record.id)}/itinerary/submission/${encodeURIComponent(key)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Saved submission is unconfirmed. Retry the original rows before starting another change.");
      accept(await response.json(), record.id); clearOwn(record.id, key); setMessage("Saved revision recovered. Load itinerary to check for later changes.");
    } catch (e) { setMessage(e instanceof Error ? e.message : "Recovery unavailable."); } finally { setBusy(false); }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!record || busy || posting.current || !canEdit) return;
    const form = new FormData(event.currentTarget); if (form.get("reviewed") !== "yes") return;
    posting.current = true; setBusy(true); setMessage("");
    try {
      const payload = { revision: record.revision, flights: flightItineraryPayload(form, "group_flight_") || [], reviewed: true };
      const key = await receiptRetryKey(localStorage, scope(record.id), payload);
      const response = await fetch(`/api/v1/workflows/ticket-seat-groups/${encodeURIComponent(record.id)}/itinerary`, { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(30000) });
      if ([400, 404, 409].includes(response.status)) { clearOwn(record.id, key); throw new Error("Change rejected. Check flight chronology or load the latest revision before saving again."); }
      if (!response.ok) throw new Error("Save is unconfirmed. Check saved submission before retrying the original rows.");
      accept(await response.json(), record.id); clearOwn(record.id, key); setMessage("Group itinerary saved. Existing seat records keep their recorded itinerary.");
    } catch (e) { setMessage(e instanceof Error ? e.message.replace(/receipt/gi, "itinerary") : "Save is unconfirmed."); } finally { posting.current = false; setBusy(false); }
  }
  return <section className="space-y-4"><h1>Group flight itinerary</h1><p>Record up to 20 chronological flights in UTC. This does not book or confirm flights. New seat reservations copy the current itinerary; existing reservations retain their recorded copy.</p><Link className="underline" href="/admin/manage/ticket-groups">Group inventory</Link>
    <form onSubmit={load} onChange={() => { setRecord(null); setMessage(""); }} className="space-y-3 rounded border border-line bg-white p-4"><ReferenceInput field={{ name: "groupId", label: "Ticket group", type: "String", reference: "ticket-groups", required: true, nullable: false }} value={groupId} disabled={busy} /><button className={button} disabled={busy}>Load itinerary</button></form>
    {message && <p role="status">{message}</p>}
    {record && <section className="space-y-3"><h2>{record.groupNumber} · Revision {record.revision}</h2>{canEdit ? <><button className={button} disabled={busy} onClick={() => void recover()}>Check saved itinerary</button><form key={formKey} onSubmit={save}><fieldset disabled={busy} className="space-y-3"><FlightItineraryFields prefix="group_flight_" label="Group flights (UTC)" initialFlights={record.flights} /><label className="flex gap-2"><input name="reviewed" value="yes" type="checkbox" required />I reviewed these flights. An empty itinerary clears the group’s recorded flights.</label><button className={button}>Save itinerary</button></fieldset></form></> : record.flights.length ? <ul>{record.flights.map((row, index) => <li key={index} className="break-words">{row.flightNumber} · {row.from} - {row.to} · {row.departureAt} - {row.arrivalAt}</li>)}</ul> : <p>No itinerary recorded.</p>}</section>}
  </section>;
}
