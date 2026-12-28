"use client";
import { Fragment, useEffect, useState, type FormEvent } from "react";

type Row = { id: string; resource: string; name: string; code: string; head: string; status: string; ledger: string | null; ledgerId: string | null };
type Result = { heads: { key: string; label: string }[]; rows: Row[]; total: number; page: number; pageSize: number; basis: string };
const resources = ["customers", "suppliers", "agents", "cash-accounts", "bank-accounts", "chart-of-accounts"];
const control = "rounded border border-line bg-white px-3 py-2 disabled:opacity-50";
const id = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value);
function valid(raw: Result, page: number, pageSize: number) {
  return raw && Array.isArray(raw.heads) && raw.heads.every(row => row && typeof row.key === "string" && typeof row.label === "string") && Array.isArray(raw.rows) && raw.rows.length <= pageSize && Number.isSafeInteger(raw.total) && raw.total >= 0 && raw.page === page && raw.pageSize === pageSize && typeof raw.basis === "string" && raw.rows.every(row => row && id(row.id) && resources.includes(row.resource) && [row.name, row.code, row.head, row.status].every(text => typeof text === "string") && (row.ledger === null ? row.ledgerId === null : ["account-ledger", "customer-ledger", "supplier-ledger"].includes(row.ledger) && id(row.ledgerId)));
}
export function AccountDirectory() {
  const [head, setHead] = useState("all"), [term, setTerm] = useState(""), [size, setSize] = useState("25");
  const [query, setQuery] = useState({ head: "all", q: "", page: 1, pageSize: 25, sort: "head", direction: "asc" });
  const [result, setResult] = useState<Result | null>(null), [heads, setHeads] = useState<Result["heads"]>([{ key: "all", label: "All heads" }]);
  const [busy, setBusy] = useState(true), [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    const params = new URLSearchParams(Object.fromEntries(Object.entries(query).map(([key, value]) => [key, String(value)])));
    void fetch("/api/v1/finance/account-directory?" + params, { cache: "no-store", redirect: "error", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]) }).then(async r => {
      if (!r.ok) throw new Error(r.status === 403 ? "Global accounts require Super Admin access." : "Account directory could not be loaded. Retry the filters.");
      const data = await r.json(); if (!valid(data, query.page, query.pageSize)) throw new Error("Account directory could not be verified.");
      if (!abort.signal.aborted) { setResult(data); setHeads(data.heads); }
    }).catch(e => { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : "Account directory unavailable."); }).finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [query]);
  function changeQuery(update: (old: typeof query) => typeof query) { setBusy(true); setError(""); setResult(null); setQuery(update); }
  function submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); changeQuery(old => ({ ...old, head, q: term.trim(), pageSize: Number(size), page: 1 })); }
  function sort(field: string) { changeQuery(old => ({ ...old, sort: field, direction: old.sort === field && old.direction === "asc" ? "desc" : "asc", page: 1 })); }
  return <section className="space-y-4" aria-label="Head wise account directory">
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3 rounded border border-line bg-white p-4"><label className="grid gap-1">Filter by Head<select aria-label="Filter by Head" className={control} value={head} onChange={e => setHead(e.target.value)}>{heads.map(row => <option key={row.key} value={row.key}>{row.label}</option>)}</select></label><label className="grid gap-1">Search accounts<input type="search" className={control} maxLength={100} value={term} onChange={e => setTerm(e.target.value)} /></label><label className="grid gap-1">Show entries<select aria-label="Show entries" className={control} value={size} onChange={e => setSize(e.target.value)}>{[10,25,50,100].map(value => <option key={value}>{value}</option>)}</select></label><button className={control} disabled={busy}>Filter</button><button className={control} type="button" disabled={!result || busy} onClick={() => window.print()}>Print this page</button></form>
    {busy && <p role="status">Loading account directory…</p>}{error && <p role="alert">{error}</p>}
    {result && <><p className="text-sm text-muted">{result.basis}</p><div className="overflow-x-auto rounded border border-line bg-white"><table className="w-full text-left text-sm"><caption className="sr-only">Head wise accounts</caption><thead><tr><th className="p-3">#</th><th className="p-3" aria-sort={query.sort === "name" ? query.direction === "asc" ? "ascending" : "descending" : "none"}><button type="button" onClick={() => sort("name")}>Account Name</button></th><th className="p-3" aria-sort={query.sort === "head" ? query.direction === "asc" ? "ascending" : "descending" : "none"}><button type="button" onClick={() => sort("head")}>Head</button></th><th className="p-3">Status</th><th className="p-3">Action</th></tr></thead><tbody>{result.rows.map((row, index) => {
      const ledgerQuery = row.ledger && row.ledgerId ? new URLSearchParams({ report: row.ledger, [row.ledger === "account-ledger" ? "accountId" : "partyId"]: row.ledgerId }) : null;
      const pdfQuery = ledgerQuery ? new URLSearchParams({ [row.ledger === "account-ledger" ? "accountId" : "partyId"]: row.ledgerId!, format: "pdf" }) : null;
      return <Fragment key={`${row.resource}:${row.id}`}>{query.sort === "head" && result.rows[index - 1]?.head !== row.head && <tr className="bg-slate-50"><th className="p-3" colSpan={5} scope="rowgroup">{row.head}</th></tr>}<tr><td className="border-t border-line p-3">{(result.page - 1) * result.pageSize + index + 1}</td><td className="border-t border-line p-3">{row.name}{row.code && <span className="ml-2 text-muted">{row.code}</span>}</td><td className="border-t border-line p-3">{row.head}</td><td className="border-t border-line p-3">{row.status}</td><td className="border-t border-line p-3"><div className="flex flex-wrap gap-3"><a className="underline" href={`/admin/manage/${row.resource}?record=${encodeURIComponent(row.id)}`}>View record</a>{ledgerQuery && <a className="underline" href={`/admin/reports?${ledgerQuery}`}>Ledger</a>}{ledgerQuery && <a className="underline" href={`/admin/reports?${ledgerQuery}&view=detailed`}>Detailed statement</a>}{ledgerQuery && <a className="underline" href={`/admin/reports?${ledgerQuery}&view=summary`}>Section summaries</a>}{pdfQuery && <a className="underline" href={`/api/v1/reports/run/${row.ledger}?${pdfQuery}`} target="_blank" rel="noreferrer">Ledger PDF</a>}</div>{!ledgerQuery && <span className="text-muted">No ledger link recorded</span>}</td></tr></Fragment>;
    })}{!result.rows.length && <tr><td colSpan={5} className="p-4">No matching accounts</td></tr>}</tbody></table></div><nav aria-label="Account directory pagination" className="flex flex-wrap items-center gap-3"><p>{result.rows.length ? (result.page - 1) * result.pageSize + 1 : 0}–{result.rows.length ? (result.page - 1) * result.pageSize + result.rows.length : 0} of {result.total} accounts</p><button className={control} disabled={busy || result.page <= 1} onClick={() => changeQuery(old => ({ ...old, page: old.page - 1 }))}>Previous</button><button className={control} disabled={busy || result.page * result.pageSize >= result.total} onClick={() => changeQuery(old => ({ ...old, page: old.page + 1 }))}>Next</button></nav></>}
  </section>;
}
