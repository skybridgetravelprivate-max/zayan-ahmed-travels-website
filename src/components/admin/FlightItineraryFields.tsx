"use client";
import { useRef, useState } from "react";

export type EditableFlight = { flightNumber: string; from: string; to: string; departureAt: string; arrivalAt: string };
export function FlightItineraryFields({ prefix, label, initialFlights = [] }: { prefix: string; label: string; initialFlights?: EditableFlight[] }) {
  const [keys, setKeys] = useState<number[]>(() => initialFlights.map((_, index) => index));
  const next = useRef(initialFlights.length);
  const control = "w-full rounded border border-line bg-white px-3 py-2";
  const button = "rounded border border-line bg-white px-3 py-2 disabled:opacity-50";
  return <fieldset className="col-span-full space-y-3"><legend>{label}</legend>
    {keys.map((key, index) => <fieldset key={key} className="grid gap-3 rounded border border-line p-3 sm:grid-cols-2 xl:grid-cols-3"><legend>Flight {index + 1}</legend>
      <input type="hidden" name={`${prefix}key`} value={key} />
      {[["number", "Flight number", 40], ["from", "From airport", 8], ["to", "To airport", 8]].map(([field, title, max]) => <label key={field}>{title}<input className={control} name={`${prefix}${key}_${field}`} defaultValue={initialFlights[key]?.[field === "number" ? "flightNumber" : field as "from" | "to"] || ""} maxLength={Number(max)} required /></label>)}
      <label>Departure (UTC)<input className={control} type="datetime-local" step="0.001" name={`${prefix}${key}_departure`} defaultValue={initialFlights[key]?.departureAt.replace(/Z$/, "") || ""} required /></label>
      <label>Arrival (UTC)<input className={control} type="datetime-local" step="0.001" name={`${prefix}${key}_arrival`} defaultValue={initialFlights[key]?.arrivalAt.replace(/Z$/, "") || ""} required /></label>
      <button className={button} type="button" onClick={() => setKeys(prior => prior.filter(value => value !== key))}>Remove flight {index + 1}</button>
    </fieldset>)}
    <button className={button} type="button" disabled={keys.length >= 20} onClick={() => { const key = next.current++; setKeys(prior => [...prior, key]); }}>Add flight</button>
  </fieldset>;
}
