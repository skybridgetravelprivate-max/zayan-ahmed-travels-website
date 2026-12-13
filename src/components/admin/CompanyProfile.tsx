"use client";

import { useEffect, useState, type FormEvent } from "react";

const fields = [
  ["companyName", "Company name", 160], ["phone", "Phone", 80], ["mobile", "Mobile / second phone", 80],
  ["whatsapp", "WhatsApp", 80], ["email", "Company email", 254], ["website", "Website", 500],
  ["address", "Address", 1000], ["country", "Country", 100], ["ntn", "NTN", 100],
  ["strn", "Sales tax registration (STRN)", 100], ["iataInfo", "IATA information", 500],
  ["footer", "Document footer", 500], ["terms", "Document terms", 4000],
] as const;
type Field = typeof fields[number][0];
type Profile = { id: string; updatedAt: string } & Record<Field, string | null>;
type Values = Record<Field, string>;
const valuesOf = (profile: Profile) => Object.fromEntries(fields.map(([key]) => [key, profile[key] ?? ""])) as Values;
const multiline = new Set<Field>(["address", "iataInfo", "footer", "terms"]);
const control = "w-full min-w-0 rounded border border-line bg-surface px-3 py-2";

function parseProfile(value: unknown): Profile {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("The company profile response could not be verified.");
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(row.id) || typeof row.updatedAt !== "string" || !Number.isFinite(Date.parse(row.updatedAt)) || new Date(row.updatedAt).toISOString() !== row.updatedAt || fields.some(([key]) => row[key] !== null && typeof row[key] !== "string") || !row.companyName) throw Error("The company profile response could not be verified.");
  return { id: row.id, updatedAt: row.updatedAt, ...Object.fromEntries(fields.map(([key]) => [key, row[key]])) } as Profile;
}

async function readResponse(response: Response) {
  if (!response.ok) {
    if (response.status === 401) throw Error("Your session expired. Sign in again; your unsaved edits are still shown.");
    if (response.status === 403) throw Error("Company profile access requires settings management permission.");
    if (response.status === 409) throw Error("The saved profile changed. Reload the saved profile and review your edits before saving again.");
    if (response.status === 404) throw Error("Company settings must be initialized before using this editor.");
    if (response.status === 400) throw Error("Check the company name, email, complete website address and field lengths.");
    throw Error("The profile could not be verified. Reload the saved profile before trying again.");
  }
  return parseProfile(await response.json());
}

export function CompanyProfile() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [values, setValues] = useState<Values | null>(null);
  const [loading, setLoading] = useState(true), [saving, setSaving] = useState(false);
  const [error, setError] = useState(""), [message, setMessage] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); let active = true;
    fetch("/api/v1/settings/company/profile", { credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) })
      .then(readResponse).then(row => { if (active) { setProfile(row); setValues(valuesOf(row)); } })
      .catch(e => { if (active) setError(e instanceof Error ? e.message : "Company profile is unavailable."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [reload]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!profile || !values || saving || loading) return;
    const changes = Object.fromEntries(fields.filter(([key]) => values[key].trim() !== (profile[key] ?? "")).map(([key]) => [key, values[key].trim() || null]));
    if (!Object.keys(changes).length) { setMessage("No profile changes to save."); return; }
    setSaving(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/v1/settings/company/profile", { method: "PATCH", credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000), headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: profile.id, version: profile.updatedAt, changes }) });
      const row = await readResponse(response); setProfile(row); setValues(valuesOf(row)); setMessage("Company profile saved.");
    } catch (e) { setError(e instanceof Error ? e.message : "Save status is unconfirmed. Reload the saved profile before retrying."); }
    finally { setSaving(false); }
  }

  return <section className="space-y-4">
    <header><h1>Company profile</h1><p className="text-muted">Company contact and document details. Changes apply to subsequently generated documents.</p></header>
    {loading && <p role="status">Loading company profile…</p>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <button type="button" className="rounded border border-line px-3 py-2" disabled={loading || saving} onClick={() => { setLoading(true); setError(""); setMessage(""); setReload(value => value + 1); }}>Reload saved profile (discards unsaved edits)</button>
    {profile && values && <form onSubmit={save} className="space-y-4 rounded border border-line bg-surface p-4">
      <fieldset disabled={loading || saving} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <legend className="sr-only">Company details</legend>
        {fields.map(([key, label, limit]) => <label key={key} className={`grid min-w-0 gap-1 ${multiline.has(key) ? "sm:col-span-2" : ""}`}>
          {label}
          {multiline.has(key)
            ? <textarea className={control} name={key} rows={key === "terms" ? 5 : 3} maxLength={limit} value={values[key]} onChange={e => setValues({ ...values, [key]: e.target.value })} />
            : <input className={control} name={key} type={key === "email" ? "email" : key === "website" ? "url" : "text"} maxLength={limit} required={key === "companyName" || key === "country"} value={values[key]} onChange={e => setValues({ ...values, [key]: e.target.value })} />}
        </label>)}
      </fieldset>
      <button type="submit" className="rounded border border-line px-4 py-2" disabled={loading || saving}>{saving ? "Saving…" : "Save company profile"}</button>
    </form>}
  </section>;
}
