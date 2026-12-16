"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ReferenceInput } from "./ManagementWorkspace";

type Kind = "TICKET" | "HOTEL" | "TRANSPORT";
type Data = { bookingNumber: string; components: { componentIndex: number; kind: string; description: string }[]; links: { componentIndex: number; kind: string; bookingId: string; reference: string | null }[] };
const resource: Record<Kind, string> = { TICKET: "tickets", HOTEL: "hotel-bookings", TRANSPORT: "transport-bookings" };

export function PackageComponentLinks({ id, canEdit = false }: { id: string; canEdit?: boolean }) {
  const [data, setData] = useState<Data | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false), [refresh, setRefresh] = useState(0);
  const pending = useRef(false);
  const endpoint = `/api/v1/umrah/package-vouchers/${encodeURIComponent(id)}/component-links`;
  useEffect(() => {
    const abort = new AbortController();
    void fetch(endpoint, { cache: "no-store", redirect: "error", signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error("Package booking links could not be loaded. Check your package and booking permissions.");
      const result = await response.json() as Data;
      if (!Array.isArray(result.components) || !Array.isArray(result.links)) throw new Error("Package booking links need review.");
      setData(result);
    }).catch((failure: unknown) => { if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : "Booking links unavailable."); });
    return () => abort.abort();
  }, [endpoint, refresh]);
  async function submit(event: FormEvent<HTMLFormElement>, componentIndex: number) {
    event.preventDefault(); if (pending.current) return;
    const form = new FormData(event.currentTarget);
    if (form.get("reviewed") !== "yes") return;
    pending.current = true; setBusy(true); setError("");
    try {
      const response = await fetch(endpoint, { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ componentIndex, bookingId: String(form.get("bookingId") || ""), reviewed: true }), signal: AbortSignal.timeout(35000) });
      if (!response.ok) throw new Error("Link not confirmed. Keep the same booking selected when retrying; separately priced or previously linked bookings cannot be attached.");
      const refreshed = await fetch(endpoint, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!refreshed.ok) throw new Error("Refresh package links to confirm the saved booking before selecting another.");
      setData(await refreshed.json() as Data);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Link not confirmed; retry the same booking."); }
    finally { pending.current = false; setBusy(false); }
  }
  return <section className="my-4 space-y-3 rounded border border-line p-4"><h2>Operational bookings billed through this package</h2>
    <p>Link an existing unpriced booking for this customer and branch. Its supplier must match a component with buying costs. Prices and receipts stay on the package. Links cannot be replaced or removed.</p>
    {error && <p role="alert">{error}</p>}
    <button type="button" className="rounded border border-line px-4 py-2" disabled={busy} onClick={() => { setError(""); setRefresh(value => value + 1); }}>Refresh saved links</button>
    {!data && !error && <p role="status">Loading package links…</p>}
    {data?.components.filter(component => component.kind in resource).map(component => {
      const linked = data.links.find(link => link.componentIndex === component.componentIndex);
      return <div key={component.componentIndex} className="rounded border border-line p-3"><p>Component {component.componentIndex + 1}: {component.kind} — {component.description}</p>
        {linked ? <p role="status">Linked booking: {linked.reference || "Reference pending"}. Billed through package {data.bookingNumber}.</p> : !canEdit ? <p>No linked booking. Package edit permission is required to attach one.</p> : <form onSubmit={event => void submit(event, component.componentIndex)}><fieldset disabled={busy} className="space-y-3">
          <ReferenceInput field={{ name: "bookingId", label: "Unpriced operational booking", reference: resource[component.kind as Kind], required: true, nullable: false, type: "String" }} value="" disabled={busy} />
          <label className="flex gap-2"><input type="checkbox" name="reviewed" value="yes" required />I reviewed the booking and this package is its only billing record.</label>
          <button type="submit" className="rounded border border-line px-4 py-2 disabled:opacity-50">Link booking</button>
        </fieldset></form>}
      </div>;
    })}
  </section>;
}
