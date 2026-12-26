"use client";

import { useRef, useState, type FormEvent } from "react";
import { compareBspStatement, comparisonCsv, type StatementComparison } from "@/lib/bsp-statement.cjs";
import { ticketGds } from "../../../backend/packages/config/ticket-route-details.cjs";

const control = "rounded border border-line bg-white px-3 py-2";
const headings = ["ticket", "currency", "status", "statementBuying", "crmBuying", "difference", "statementRows", "crmRows"] as const;
export function BspStatementComparison() {
  const [rows, setRows] = useState<StatementComparison[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState("");
  const [page, setPage] = useState(1);
  const version = useRef(0);
  function clear() { version.current++; setRows(null); setError(""); setScope(""); setBusy(false); setPage(1); }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget), request = ++version.current;
    setRows(null); setError(""); setBusy(true); setPage(1);
    try {
      const file = data.get("statement"), from = String(data.get("from") || ""), to = String(data.get("to") || ""), gds = String(data.get("gds") || "");
      if (!(file instanceof File) || !file.size || file.size > 2 * 1024 * 1024) throw new Error("Choose a statement CSV up to 2 MB.");
      if (!from || !to || from > to) throw new Error("Select a valid ticket sale period.");
      const statement = await file.text();
      // Validate statement before fetching confidential CRM records.
      compareBspStatement(statement, "");
      if (version.current !== request) return;
      const query = new URLSearchParams({ from, to, format: "csv", ...(gds ? { gds } : {}) });
      const response = await fetch(`/api/v1/reports/run/gds-tickets?${query}`, { credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw new Error(response.status === 401 ? "Session expired. Sign in again." : response.status === 403 ? "Super Admin report access is required." : "Ticket export failed. Narrow the period and retry.");
      if (!response.headers.get("content-type")?.includes("text/csv")) throw new Error("Ticket export was not a CSV response.");
      const compared = compareBspStatement(statement, await response.text());
      if (version.current !== request) return;
      setScope(`${from} through ${to} (UTC first sale date) · GDS: ${gds || "All"} · ${file.name}`);
      setRows(compared);
    } catch (e) { if (version.current === request) setError(e instanceof Error ? e.message : "Comparison failed."); }
    finally { if (version.current === request) setBusy(false); }
  }
  function download() {
    if (!rows) return;
    const csv = `"Comparison scope","${scope.replaceAll('"', '""')}"\r\n` + comparisonCsv(rows);
    const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "ticket-statement-comparison.csv"; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className="mb-6 space-y-3 rounded border border-line p-4" aria-labelledby="bsp-compare-title">
    <h2 id="bsp-compare-title">Ticket statement comparison</h2>
    <p>Prepare a gross buying-amount CSV with exactly these headers: <code>ticket,currency,buying</code>. Use 13-digit ticket numbers, three-letter currencies and non-negative amounts with at most two decimal places. Map your statement to this format before uploading.</p>
    <p>Matches use ticket number and currency against all saved GDS sales in the selected period, including every export page. Difference is statement minus CRM buying. Refunds, duplicate tickets and unnumbered records require review. This compares original ticket buying amounts, not BSP net remittance, fees, commission or tax. It does not confirm a provider settlement.</p>
    <p>The file stays in this browser tab. Comparison does not save records or post payments. Download the results if needed before leaving.</p>
    <form onSubmit={submit} onChange={clear} onInvalidCapture={clear} className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1">Statement CSV<input className={control} type="file" name="statement" accept=".csv,text/csv" required /></label>
      <label className="grid gap-1">Sale from (UTC)<input className={control} type="date" name="from" required /></label>
      <label className="grid gap-1">Sale through (UTC)<input className={control} type="date" name="to" required /></label>
      <label className="grid gap-1">GDS<select className={control} name="gds"><option value="">All recorded and unknown providers</option><option value="NOT_RECORDED">Not recorded</option>{ticketGds.map(gds => <option key={gds} value={gds}>{gds}</option>)}</select></label>
      <button className={control} disabled={busy}>{busy ? "Comparing…" : "Compare statement"}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Loading the complete ticket export…</p>}
    {rows && <>
      <p>{scope}</p><p role="status">{rows.filter(row => row.status === "MATCHED").length} matched · {rows.filter(row => row.status !== "MATCHED").length} require review · {rows.length} comparison rows. Currencies are compared separately.</p>
      <button className={control} onClick={download}>Download comparison CSV</button>
      <div className="overflow-x-auto"><table className="w-full text-left text-sm"><caption>Statement comparison — page {page}</caption><thead><tr>{headings.map(key => <th className="p-2" key={key}>{key}</th>)}</tr></thead><tbody>{rows.slice((page - 1) * 50, page * 50).map((row, i) => <tr key={i}>{headings.map(key => <td className="border-t border-line p-2" key={key}>{row[key]}</td>)}</tr>)}</tbody></table></div>
      <nav aria-label="Statement comparison pagination" className="flex gap-3"><button className={control} disabled={page === 1} onClick={() => setPage(page - 1)}>Previous comparison page</button><button className={control} disabled={page * 50 >= rows.length} onClick={() => setPage(page + 1)}>Next comparison page</button></nav>
    </>}
  </section>;
}
