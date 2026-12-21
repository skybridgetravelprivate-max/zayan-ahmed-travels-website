"use client";
import { useRef, useState } from "react";
import { clearReceiptRetry, receiptRetryKey, savedReceiptRetryKey } from "@/lib/receipt-retry";
import { verifiedFinancialAction, type SavedFinancialAction } from "@/lib/financial-actions";

export function useFinancialAction(endpoint: string, username: string, action: SavedFinancialAction["action"]) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState<SavedFinancialAction | null>(null);
  const lock = useRef(false), scope = `${endpoint}:${username}`;
  async function run(work: () => Promise<void>) { if (lock.current) return; lock.current = true; setBusy(true); setError(""); try { await work(); } catch (e) { setError(e instanceof Error ? e.message : "Financial action unavailable."); } finally { lock.current = false; setBusy(false); } }
  function requireNoPending() { if (savedReceiptRetryKey(localStorage, scope)) throw new Error("Recover the pending submission before changing this review."); }
  async function open(id: string) { await run(async () => { const r = await fetch(`${endpoint}/${encodeURIComponent(id)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(65000) }); if (!r.ok) throw new Error("Saved financial evidence unavailable."); setSaved(verifiedFinancialAction(await r.json(), action)); }); }
  async function recover() { await run(async () => { const key = savedReceiptRetryKey(localStorage, scope); if (!key) throw new Error("No pending submission is stored in this browser."); const r = await fetch(`${endpoint}/submission/${encodeURIComponent(key)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(65000) }); if (!r.ok) throw new Error("Not confirmed yet. Preserve this submission and retry the same reviewed request; do not create another."); setSaved(verifiedFinancialAction(await r.json(), action)); clearReceiptRetry(localStorage, scope); }); }
  async function post(url: string, body: Record<string, unknown>) {
    const key = await receiptRetryKey(localStorage, scope, body);
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(65000) });
    if (!r.ok) { let rejection: unknown; if (r.status === 409) try { rejection = await r.json(); } catch { /* Unreadable outcomes retain the original retry identity. */ } if (r.status === 400 || (r.status === 409 && (rejection as { code?: unknown } | null)?.code === "FINANCIAL_ACTION_NOT_POSTED")) { clearReceiptRetry(localStorage, scope); throw new Error("This request was not posted. Refresh the review and check the amounts, dates and accounts."); } throw new Error("Unconfirmed. Check saved submission before any new financial action."); }
    setSaved(verifiedFinancialAction(await r.json(), action)); clearReceiptRetry(localStorage, scope);
  }
  return { busy, error, saved, setSaved, run, open, recover, requireNoPending, post };
}
