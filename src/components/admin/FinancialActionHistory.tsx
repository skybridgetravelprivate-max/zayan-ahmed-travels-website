"use client";
import { useEffect, useState } from "react";
type History = { page: number; total: number; rows: { id: string; reference: string; date: string; amountPKR: string; method: string }[] };
export function FinancialActionHistory({ endpoint, onOpen, disabled, revision }: { endpoint: string; onOpen: (id: string) => void; disabled: boolean; revision: string }) {
  const [history, setHistory] = useState<History | null>(null), [error, setError] = useState(""), [loading, setLoading] = useState(false);
  async function read(page: number) {
    const r = await fetch(`${endpoint}?page=${page}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error("Saved history unavailable.");
    const v = await r.json() as History;
    if (!v || v.page !== page || !Number.isSafeInteger(v.total) || v.total < 0 || !Array.isArray(v.rows) || v.rows.length > 25 || v.rows.some(row => !/^fac_[a-f0-9]{64}$/.test(row.id) || typeof row.reference !== "string" || typeof row.amountPKR !== "string")) throw new Error("Saved history requires review.");
    return v;
  }
  useEffect(() => { let active = true; void read(1).then(v => { if (active) setHistory(v); }).catch(() => { if (active) setError("Saved history unavailable."); }); return () => { active = false; }; }, [endpoint, revision]); // eslint-disable-line react-hooks/exhaustive-deps -- read uses only the endpoint tracked here.
  async function load(page: number) { setLoading(true); setError(""); try { setHistory(await read(page)); } catch { setError("Saved history unavailable."); } finally { setLoading(false); } }
  return <section className="space-y-3"><h2>Recorded history</h2>{error && <p role="alert">{error}</p>}<ul>{history?.rows.map(row => <li key={row.id}><button type="button" disabled={disabled || loading} className="underline" onClick={() => onOpen(row.id)}>{row.reference} · {row.date.slice(0, 10)} · PKR {row.amountPKR} · {row.method}</button></li>)}</ul><div className="flex gap-3"><button type="button" disabled={disabled || loading || !history || history.page <= 1} onClick={() => void load(history!.page - 1)}>Previous</button><button type="button" disabled={disabled || loading || !history || history.page * 25 >= history.total} onClick={() => void load(history!.page + 1)}>Next</button><button type="button" disabled={disabled || loading} onClick={() => void load(history?.page ?? 1)}>Reload history</button></div></section>;
}
