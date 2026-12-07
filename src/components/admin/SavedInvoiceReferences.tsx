"use client";
import { useEffect, useState } from "react";
type References = { manualVoucherNo: string | null; consultantName: string | null; shirkaName: string | null };
export function SavedInvoiceReferences({ kind, sourceId }: { kind: string; sourceId: string }) {
  const key = `${kind}:${sourceId}`;
  const [result, setResult] = useState<{ key: string; value: References | null; error: boolean } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/v1/workflows/invoice-context/${encodeURIComponent(kind)}/${encodeURIComponent(sourceId)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) })
      .then(async response => {
        if (response.status === 404) return null;
        if (!response.ok) throw new Error("Unavailable");
        const data = await response.json();
        if (!data || ["manualVoucherNo", "consultantName", "shirkaName"].some(key => data[key] !== null && typeof data[key] !== "string")) throw new Error("Invalid references");
        return data as References;
      }).then(data => { if (!controller.signal.aborted) setResult({ key, value: data, error: false }); })
      .catch(() => { if (!controller.signal.aborted) setResult({ key, value: null, error: true }); });
    return () => controller.abort();
  }, [kind, sourceId, key]);
  if (result?.key !== key) return null;
  if (result.error) return <p role="alert">Saved invoice references could not be loaded.</p>;
  const value = result.value;
  if (!value) return null;
  return <dl aria-label="Saved invoice references" className="my-3 grid gap-3 rounded border border-line bg-white p-4 sm:grid-cols-3">
    <div><dt>Manual voucher number</dt><dd>{value.manualVoucherNo || "—"}</dd></div>
    <div><dt>Consultant</dt><dd>{value.consultantName || "—"}</dd></div>
    <div><dt>Shirka company</dt><dd>{value.shirkaName || "—"}</dd></div>
  </dl>;
}
