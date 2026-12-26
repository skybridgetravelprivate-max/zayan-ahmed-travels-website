"use client";

import { QuotationCurrencyFields } from "./QuotationCurrencyFields";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { foreignPricing, readForeignPricing, type ForeignPriceSide, type ForeignPricingInput, type ForeignPricingSnapshot } from "../../../backend/packages/config/foreign-pricing.cjs";
import { ReferenceInput } from "./ManagementWorkspace";
import { InvoiceContextFields } from "./InvoiceContextFields";
import { SavedInvoiceReferences } from "./SavedInvoiceReferences";
import { invoiceContextPayload } from "@/lib/invoice-context";
import { canonicalMoney } from "@/lib/staff-management";
import { moneyCents as cents, formatMoneyCents as formatted } from "@/lib/accounting-money";
import { receiptRetryKey, savedReceiptRetryKey, clearReceiptRetry } from "@/lib/receipt-retry";

type Line = { id: number; description: string; qty: string; sell: string; buy: string; visaDetails?: Record<string, string>; quotation?: ForeignPricingInput };
const visaFields = { fullName: "Full name", fatherName: "Father name", phone: "Phone", passportNo: "Passport number", country: "Country", visaType: "Visa type", visaNumber: "Visa number (if issued)", travelDate: "Travel date", exitDate: "Exit date" };
type Summary = { foreignPricing?: ForeignPricingSnapshot | null; id: string; invoiceNumber: string; date: string; status: string; net: string; cost: string; paid: string; customer: { fullName: string } | null; supplier: { name: string } | null };
const initial = (): Line[] => [{ id: 0, description: "", qty: "1", sell: "", buy: "" }];
const control = "w-full rounded border border-line bg-white px-3 py-2";
const button = "rounded border border-line bg-white px-4 py-2 disabled:opacity-50";

function savedLineQuotations(raw: unknown) {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { lines?: unknown }).lines)) throw new Error("Saved invoice lines could not be verified.");
  const result: { index: number; name: string; quote: ForeignPricingSnapshot }[] = [];
  for (const [index, line] of ((raw as { lines: Record<string, unknown>[] }).lines).entries()) {
    const quote = readForeignPricing(line.foreignPricing);
    if (quote) {
      if (line.qty !== 1 || canonicalMoney(String(line.unitCost)) !== quote.buying.baseAmount || canonicalMoney(String(line.unitPrice)) !== quote.selling.baseAmount || canonicalMoney(String(line.amount)) !== quote.selling.baseAmount) throw new Error("Saved passenger quotation does not reconcile.");
      const details = line.visaDetails && typeof line.visaDetails === "object" && !Array.isArray(line.visaDetails) ? line.visaDetails as Record<string, unknown> : {};
      const name = typeof line.fullName === "string" ? line.fullName : typeof details.fullName === "string" ? details.fullName : `Saved line ${index + 1}`;
      result.push({ index, name, quote });
    }
  }
  return result;
}

export function ServiceInvoices({ username, kind = "GENERAL" }: { username: string; kind?: "GENERAL" | "VISA" }) {
  const [revision, setRevision] = useState(0);
  return <ServiceInvoiceForm key={`${kind}:${revision}`} username={username} kind={kind} onNew={() => setRevision(v => v + 1)} />;
}

function ServiceInvoiceForm({ username, onNew, kind }: { username: string; onNew: () => void; kind: "GENERAL" | "VISA" }) {
  const query = useSearchParams();
  const visa = kind === "VISA", endpoint = visa ? "visa-vouchers" : "service-vouchers";
  const [lines, setLines] = useState<Line[]>(initial);
  const [foreign, setForeign] = useState(false);
  const [foreignBuy, setForeignBuy] = useState<ForeignPriceSide>({ currency: "PKR", amount: "", roe: "1" });
  const [foreignSell, setForeignSell] = useState<ForeignPriceSide>({ currency: "PKR", amount: "", roe: "1" });
  let converted: ReturnType<typeof foreignPricing> | undefined;
  let conversionError = "";
  if (foreign) {
    try { converted = foreignPricing({ buying: foreignBuy, selling: foreignSell }); }
    catch (error) { conversionError = error instanceof Error ? error.message : "Check foreign pricing"; }
  }
  const postingLines = foreign ? [{ ...lines[0], qty: "1", buy: converted?.buying.baseAmount || "", sell: converted?.selling.baseAmount || "" }] : lines;
  const serial = useRef(1), submitting = useRef(false);
  const [tax, setTax] = useState(""), [discount, setDiscount] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState("");
  const [savedId, setSavedId] = useState("");
  const [savedQuotes, setSavedQuotes] = useState<{ index: number; name: string; quote: ForeignPricingSnapshot }[]>([]);
  const [quotesInvoice, setQuotesInvoice] = useState("");
  const [history, setHistory] = useState<{ rows: Summary[]; total: number; page: number } | null>(null);
  const [historyError, setHistoryError] = useState("");
  const [receiptInvoice, setReceiptInvoice] = useState<Summary | null>(null);
  const scope = `${visa ? "visa" : "service"}-voucher:${username}`;
  const load = useCallback(async (page = 1) => {
    setHistoryError("");
    try {
      const response = await fetch(`/api/v1/finance/${endpoint}?page=${page}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Invoice history is unavailable.");
      const data = await response.json();
      if (!Array.isArray(data.rows) || data.rows.some((row: Summary) => !row || typeof row.id !== "string" || typeof row.invoiceNumber !== "string" || typeof row.date !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(row.date) || typeof row.status !== "string" || [row.net, row.cost, row.paid].some(value => typeof value !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(value)) || (row.customer !== null && typeof row.customer?.fullName !== "string") || (row.supplier !== null && typeof row.supplier?.name !== "string")) || !Number.isSafeInteger(data.total) || data.page !== page) throw new Error("Invoice history could not be verified.");
      for (const row of data.rows) { const savedPricing = readForeignPricing(row.foreignPricing); if (savedPricing && (savedPricing.buying.baseAmount !== canonicalMoney(row.cost) || savedPricing.selling.baseAmount !== canonicalMoney(row.net))) throw new Error("Saved conversion does not reconcile."); }
      setHistory(data);
    } catch (e) { setHistoryError(e instanceof Error ? e.message : "Invoice history is unavailable."); }
  }, [endpoint]);
  useEffect(() => { void load(); }, [load]);
  let sell = BigInt(0), buy = BigInt(0), net = BigInt(0), valid = true;
  try {
    for (const line of postingLines) {
      if (!/^\d+$/.test(line.qty) || Number(line.qty) < 1 || Number(line.qty) > 2147483647 || !line.description.trim() || !line.sell || !line.buy) { valid = false; continue; }
      sell += cents(line.sell) * BigInt(line.qty); buy += cents(line.buy) * BigInt(line.qty);
    }
    net = sell + cents(tax) - cents(discount);
    if (net < BigInt(0) || (foreign && !converted)) valid = false;
  } catch { valid = false; }
  const change = (id: number, key: keyof Omit<Line, "id" | "visaDetails" | "quotation">, value: string) => setLines(prior => prior.map(line => line.id === id ? { ...line, [key]: value } : line));
  const changeLineQuote = (id: number, quotation?: ForeignPricingInput) => setLines(prior => prior.map(line => {
    if (line.id !== id) return line;
    if (!quotation) return { ...line, quotation: undefined };
    try { const quote = foreignPricing(quotation); return { ...line, quotation, qty: "1", buy: quote.buying.baseAmount, sell: quote.selling.baseAmount }; }
    catch { return { ...line, quotation, qty: "1", buy: "", sell: "" }; }
  }));

  async function confirmSaved() {
    setBusy(true); setError("");
    try {
      const key = savedReceiptRetryKey(localStorage, scope);
      if (!key) throw new Error("No pending invoice submission is saved in this browser.");
      const response = await fetch(`/api/v1/finance/${endpoint}/submission/${encodeURIComponent(key)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Invoice is unconfirmed. Retry its original details before starting another invoice.");
      const result = await response.json();
      if (typeof result.invoiceNumber !== "string") throw new Error("Invoice confirmation is unavailable.");
      setSavedQuotes(savedLineQuotations(result));
      if (visa) setQuotesInvoice(result.invoiceNumber);
      setSaved(result.invoiceNumber); setSavedId(typeof result.id === "string" ? result.id : ""); clearReceiptRetry(localStorage, scope); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Invoice recovery is unavailable."); } finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || busy || saved || !valid) return;
    const form = new FormData(event.currentTarget);
    if (form.get("review") !== "yes") return;
    submitting.current = true; setBusy(true); setError("");
    try {
      const payload = { ...(foreign ? { foreignPricing: { buying: foreignBuy, selling: foreignSell } } : {}), context: invoiceContextPayload(form), date: String(form.get("date")), branchId: String(form.get("branchId") || "") || undefined, customerId: String(form.get("customerId") || ""), supplierId: String(form.get("supplierId") || "") || undefined, notes: String(form.get("notes") || ""), tax: canonicalMoney(tax || "0"), discount: canonicalMoney(discount || "0"), lines: postingLines.map(line => ({ ...(visa && line.quotation ? { foreignPricing: line.quotation } : {}), description: line.description, qty: Number(line.qty), unitPrice: canonicalMoney(line.sell), cost: canonicalMoney(line.buy), ...(visa ? { visaDetails: line.visaDetails || {}, passengerId: String(form.get(`passenger_${line.id}`) || "") || undefined, visaApplicationId: String(form.get(`application_${line.id}`) || "") || undefined } : {}) })) };
      const key = await receiptRetryKey(localStorage, scope, payload);
      const response = await fetch(`/api/v1/finance/${endpoint}`, { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20000) });
      if ([400, 404].includes(response.status)) { clearReceiptRetry(localStorage, scope); throw new Error("Invoice was rejected without posting. Check the billing branch, active supplier, quantities and amounts."); }
      if (!response.ok) throw new Error("Invoice was not confirmed. Preserve its original details and check saved submission before retrying.");
      const result = await response.json();
      if (typeof result.invoiceNumber !== "string") throw new Error("Invoice confirmation is unavailable. Check saved submission.");
      setSavedQuotes(savedLineQuotations(result));
      if (visa) setQuotesInvoice(result.invoiceNumber);
      setSaved(result.invoiceNumber); setSavedId(typeof result.id === "string" ? result.id : ""); clearReceiptRetry(localStorage, scope); await load();
    } catch (e) { setError(e instanceof Error && /receipt/i.test(e.message) ? "A prior invoice is unconfirmed. Retry its original details or check saved submission." : e instanceof Error ? e.message : "Invoice was not confirmed."); }
    finally { submitting.current = false; setBusy(false); }
  }

  async function reviewQuotations(id: string) {
    if (busy) return;
    setBusy(true); setHistoryError("");
    try {
      const response = await fetch(`/api/v1/finance/visa-vouchers/${encodeURIComponent(id)}/quotations`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Saved visa quotations could not be loaded.");
      const result = await response.json();
      if (typeof result.invoiceNumber !== "string") throw new Error("Saved visa invoice could not be verified.");
      const quotes = savedLineQuotations(result);
      setSavedQuotes(quotes); setQuotesInvoice(result.invoiceNumber);
    } catch (failure) { setHistoryError(failure instanceof Error ? failure.message : "Saved visa quotations are unavailable."); }
    finally { setBusy(false); }
  }

  return <section className="space-y-4"><header><h1>{visa ? "Visa Invoice" : query.get("mode") === "quick" ? "Quick Invoice" : "General Invoice"}</h1>{visa && <p>One billing customer and supplier per invoice; one passenger per line. This financial invoice does not issue or verify a visa. Record only confirmed visa numbers. Optional links must match the saved name/passport, invoice branch and application country/customer. Linking does not change or approve an application. Each passenger may have independent buying/selling quotations. Final ledger prices and receipts remain PKR.</p>}<p>Quick invoices multiply PKR unit rates by quantity. General foreign invoices convert independent buying and selling quotations into PKR. Dates are recorded at UTC midnight.</p></header>
    {error && <p role="alert">{error}</p>}
    <button type="button" className={button} disabled={busy || !!saved} onClick={() => void confirmSaved()}>Check saved submission</button>
    {saved && <div><p role="status">Invoice confirmed: {saved}.</p><button type="button" className={button} onClick={onNew}>Start another invoice</button></div>}
    {quotesInvoice && <details open><summary>Saved quotations for {quotesInvoice}</summary>{!savedQuotes.length && <p>No passenger quotation currency was recorded.</p>}{savedQuotes.map(({ index, name, quote }) => <p key={index}>{name}: buying {quote.buying.currency} {quote.buying.amount} × {quote.buying.roe} = PKR {quote.buying.baseAmount}; selling {quote.selling.currency} {quote.selling.amount} × {quote.selling.roe} = PKR {quote.selling.baseAmount}.</p>)}</details>}
    <form onSubmit={submit}><InvoiceContextFields disabled={busy || !!saved} />{saved && <SavedInvoiceReferences kind={kind} sourceId={savedId} />}<fieldset className="space-y-4" disabled={busy || !!saved}><legend className="sr-only">Invoice details</legend>
      <div className="grid gap-3 sm:grid-cols-3"><label>Date (UTC)<input className={control} name="date" type="date" required /></label><ReferenceInput field={{ name: "branchId", label: "Branch (default if blank)", type: "String", reference: "branches", required: false, nullable: true }} value="" disabled={busy || !!saved} /><ReferenceInput field={{ name: "customerId", label: "Billing customer", type: "String", reference: "customers", required: true, nullable: false }} value="" disabled={busy || !!saved} /><ReferenceInput field={{ name: "supplierId", label: "Supplier account", type: "String", reference: "suppliers", required: buy > BigInt(0), nullable: true }} value="" disabled={busy || !!saved} /></div>
      {!visa && <label className="flex gap-2"><input type="checkbox" checked={foreign} disabled={lines.length !== 1} onChange={e => { setForeign(e.target.checked); setTax("0"); setDiscount("0"); }} />General invoice with separate quotation currencies and ROE (one service line)</label>}
      {foreign && <><QuotationCurrencyFields label="Invoice" value={{ buying: foreignBuy, selling: foreignSell }} onChange={value => { setForeignBuy(value.buying); setForeignSell(value.selling); }} />{conversionError && <p role="status">{conversionError}</p>}</>}
      {postingLines.map((line, index) => <fieldset key={line.id} className="grid gap-3 rounded border border-line bg-white p-4 sm:grid-cols-2 xl:grid-cols-4"><legend>{visa ? "Passenger" : "Service line"} {index + 1}</legend>{visa && <><ReferenceInput field={{ name: `passenger_${line.id}`, label: `Linked passenger for line ${index + 1} (optional)`, type: "String", reference: "passengers", required: false, nullable: true }} value="" disabled={busy || !!saved} /><ReferenceInput field={{ name: `application_${line.id}`, label: `Linked visa application for line ${index + 1} (optional)`, type: "String", reference: "visa-applications", required: false, nullable: true }} value="" disabled={busy || !!saved} /></>}{visa && Object.entries(visaFields).map(([field, label]) => <label key={field}>{label}<input className={control} type={field.endsWith("Date") ? "date" : "text"} maxLength={200} required={["fullName", "passportNo", "country"].includes(field)} value={line.visaDetails?.[field] || ""} onChange={e => setLines(prior => prior.map(row => row.id === line.id ? { ...row, visaDetails: { ...row.visaDetails, [field]: e.target.value } } : row))} /></label>)}<label>Description<input className={control} maxLength={2000} value={line.description} onChange={e => change(line.id, "description", e.target.value)} required /></label><label>Quantity<input readOnly={visa || foreign} className={control} inputMode="numeric" value={line.qty} onChange={e => change(line.id, "qty", e.target.value)} required /></label><label>Unit buying (PKR)<input className={control} inputMode="decimal" value={line.buy} readOnly={foreign || !!line.quotation} onChange={e => change(line.id, "buy", e.target.value)} required /></label><label>Unit selling (PKR)<input className={control} inputMode="decimal" value={line.sell} readOnly={foreign || !!line.quotation} onChange={e => change(line.id, "sell", e.target.value)} required /></label>{visa && <><label className="flex gap-2"><input type="checkbox" checked={!!line.quotation} onChange={event => changeLineQuote(line.id, event.target.checked ? { buying: { currency: "PKR", amount: line.buy, roe: "1" }, selling: { currency: "PKR", amount: line.sell, roe: "1" } } : undefined)} />Passenger quotation currencies and ROE</label>{line.quotation && <QuotationCurrencyFields label={`Passenger ${index + 1}`} value={line.quotation} onChange={value => changeLineQuote(line.id, value)} />}</>}<button className={button} type="button" disabled={foreign || lines.length <= 1} onClick={() => setLines(prior => prior.filter(row => row.id !== line.id))}>Remove service line {index + 1}</button></fieldset>)}
      <button className={button} type="button" disabled={foreign || lines.length >= (visa ? 50 : 500)} onClick={() => setLines(prior => [...prior, { id: serial.current++, description: "", qty: "1", sell: "", buy: "" }])}>{visa ? "Add passenger" : "Add service line"}</button>
      <div className="grid gap-3 sm:grid-cols-3"><label>Tax amount<input readOnly={visa || foreign} className={control} inputMode="decimal" value={tax} onChange={e => setTax(e.target.value)} /></label><label>Discount amount<input readOnly={visa || foreign} className={control} inputMode="decimal" value={discount} onChange={e => setDiscount(e.target.value)} /></label><label>Notes<textarea className={control} name="notes" maxLength={2000} /></label></div>
      <p aria-live="polite">{valid ? `Buying ${formatted(buy)} · Selling ${formatted(sell)} · Customer total ${formatted(net)} · Difference ${formatted(net - buy)}` : "Complete descriptions and whole-number quantities, using amounts with up to two decimal places."}</p>
      <label className="flex gap-2"><input type="checkbox" name="review" value="yes" required />I reviewed the customer, supplier, quantities and final amounts and authorize posting this invoice.</label><button className={button} disabled={!valid}>Post invoice</button>
    </fieldset></form>
    <section id="invoice-history" className="space-y-3"><h2>Invoice history</h2>{historyError && <p role="alert">{historyError}</p>}<button className={button} type="button" onClick={() => void load(history?.page || 1)}>Reload invoices</button>{history && <><p>{history.total} invoices · Page {history.page}</p><div className="relative overflow-x-auto rounded border border-line bg-white"><table className="w-full text-left text-sm"><caption className="sr-only">Service invoice history</caption><thead><tr>{["Invoice", "Date", "Customer", "Supplier", "Status", "Buying", "Customer total", "Paid", "Action"].map(title => <th key={title} className="p-3">{title}</th>)}</tr></thead><tbody>{history.rows.map(row => <tr key={row.id}>{[row.invoiceNumber, row.date.slice(0,10), row.customer?.fullName || "—", row.supplier?.name || "Not recorded", row.status, canonicalMoney(row.cost), canonicalMoney(row.net), canonicalMoney(row.paid)].map((text, i) => <td key={i} className="border-t border-line p-3">{text}</td>)}<td className="border-t border-line p-3">{row.foreignPricing && <details><summary>Saved currencies / ROE</summary><p>Buying {row.foreignPricing.buying.currency} {row.foreignPricing.buying.amount} × {row.foreignPricing.buying.roe} = PKR {row.foreignPricing.buying.baseAmount}</p><p>Selling {row.foreignPricing.selling.currency} {row.foreignPricing.selling.amount} × {row.foreignPricing.selling.roe} = PKR {row.foreignPricing.selling.baseAmount}</p></details>}{visa && <button type="button" className={button} disabled={busy} onClick={() => void reviewQuotations(row.id)}>Review saved quotations</button>}<a className="mr-3 underline" href={`/api/v1/pdf/service-invoice/${encodeURIComponent(row.id)}?mode=INCLUDED`} target="_blank" rel="noreferrer">Invoice PDF</a><button type="button" className={button} disabled={row.status !== "POSTED" || !row.customer || cents(row.net) <= cents(row.paid)} onClick={() => setReceiptInvoice(row)}>Record receipt for {row.invoiceNumber}</button></td></tr>)}</tbody></table></div><nav aria-label="Invoice pagination" className="flex gap-3"><button className={button} disabled={history.page <= 1} onClick={() => void load(history.page - 1)}>Previous</button><button className={button} disabled={history.page * 50 >= history.total} onClick={() => void load(history.page + 1)}>Next</button></nav></>}</section>
    {receiptInvoice && <ServiceInvoiceReceipt key={receiptInvoice.id} invoice={receiptInvoice} username={username} onSaved={() => void load(history?.page || 1)} onClose={() => setReceiptInvoice(null)} />}
  </section>;
}

function ServiceInvoiceReceipt({ invoice, username, onSaved, onClose }: { invoice: Summary; username: string; onSaved: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState("");
  const posting = useRef(false);
  async function recover() {
    setBusy(true); setError("");
    try {
      const key = savedReceiptRetryKey(localStorage, username);
      if (!key) throw new Error("No pending receipt is saved in this browser.");
      const response = await fetch(`/api/v1/finance/receipts/submission/${encodeURIComponent(key)}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Receipt is not confirmed. Preserve and retry its original details.");
      const value = await response.json();
      if (typeof value.receiptNo !== "string") throw new Error("Receipt confirmation is unavailable.");
      setSaved(value.receiptNo); clearReceiptRetry(localStorage, username); onSaved();
    } catch (e) { setError(e instanceof Error ? e.message : "Receipt recovery is unavailable."); } finally { setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (posting.current || busy || saved) return;
    const form = new FormData(event.currentTarget);
    if (form.get("review") !== "yes") return;
    posting.current = true; setBusy(true); setError("");
    try {
      const payload = { serviceInvoiceId: invoice.id, amount: canonicalMoney(String(form.get("amount"))), method: String(form.get("method")), notes: String(form.get("notes") || "") };
      const key = await receiptRetryKey(localStorage, username, payload);
      const response = await fetch("/api/v1/finance/receipts", { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Receipt was not confirmed. Check saved submission and receipt review history before retrying its original details.");
      const value = await response.json();
      if (typeof value.receiptNo !== "string") throw new Error("Receipt confirmation is unavailable. Check saved submission.");
      setSaved(value.receiptNo); clearReceiptRetry(localStorage, username); onSaved();
    } catch (e) { setError(e instanceof Error ? e.message : "Receipt was not confirmed."); } finally { posting.current = false; setBusy(false); }
  }
  return <section aria-label="Invoice receipt" className="space-y-3 rounded border border-line bg-white p-4"><h2>Receipt for {invoice.invoiceNumber}</h2><p>Last loaded outstanding amount: {formatted(cents(invoice.net) - cents(invoice.paid))} PKR. Saved receipts must be reviewed before another payment for the same customer.</p>{error && <p role="alert">{error}</p>}{saved && <div><p role="status">Saved receipt found: {saved}. Review its details and invoice allocation in receipt history.</p><Link className="underline" href={`/admin/manage/receipts?q=${encodeURIComponent(saved)}`}>Review saved receipt</Link></div>}<button type="button" className={button} disabled={busy || !!saved} onClick={() => void recover()}>Check saved receipt submission</button><form onSubmit={submit}><fieldset className="grid gap-3 sm:grid-cols-2" disabled={busy || !!saved}><legend className="sr-only">Receipt details</legend><label>Amount<input className={control} name="amount" inputMode="decimal" required /></label><label>Method<select className={control} name="method" required><option value="">Select method</option><option value="CASH">Cash</option><option value="BANK">Bank</option></select></label><label>Notes<input className={control} name="notes" maxLength={4000} /></label><label className="flex gap-2"><input type="checkbox" name="review" value="yes" required />I reviewed the invoice, received amount and method and authorize this receipt.</label><button className={button}>Record invoice receipt</button></fieldset></form><button type="button" className={button} disabled={busy} onClick={onClose}>Close receipt form</button></section>;
}
