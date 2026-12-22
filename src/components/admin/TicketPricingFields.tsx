"use client";

import { useState } from "react";
import { ticketPricing, ticketPercentageAmount, type TicketPricingInput, type TicketPricingSnapshot } from "../../../backend/packages/config/ticket-pricing.cjs";

const percentageTargets = [
  ["airlineCommission", "Airline commission reduction", "buying"],
  ["buyingPsf", "Buying PSF", "buying"],
  ["airlineWithholding", "Agreed airline withholding adjustment", "buying"],
  ["partyCommission", "Party commission reduction", "selling"],
  ["psf", "Selling PSF", "selling"],
  ["partyWithholding", "Agreed party withholding adjustment", "selling"],
  ["fareCharge", "Agreed fare charge", "selling"],
] as const;
type PercentageTarget = typeof percentageTargets[number][0];

function PercentageEntry({ value, onChange, buyingCurrency, sellingCurrency }: { value: TicketPricingInput; onChange: (value: TicketPricingInput) => void; buyingCurrency: string; sellingCurrency: string }) {
  const [target, setTarget] = useState<PercentageTarget>("airlineCommission");
  const [base, setBase] = useState("");
  const [rate, setRate] = useState("");
  const [applied, setApplied] = useState<string | null>(null);
  const choice = percentageTargets.find(item => item[0] === target)!;
  const currency = choice[2] === "buying" ? buyingCurrency : sellingCurrency;
  const currentAmount = target === "fareCharge" ? value.fareCharge.amount : value[target];
  const control = "w-full rounded border border-line bg-white px-3 py-2";
  let amount: string | undefined;
  let error = "Enter a base amount and percentage.";
  try { amount = ticketPercentageAmount(base, rate); } catch (reason) { if (base && rate) error = reason instanceof Error ? reason.message : "Invalid percentage"; }
  function apply() {
    if (amount === undefined) return;
    onChange(target === "fareCharge" ? { ...value, fareCharge: { ...value.fareCharge, amount } } : { ...value, [target]: amount });
    setApplied(amount);
  }
  return <details className="rounded border border-line p-3"><summary>Calculate an adjustment from a percentage</summary>
    <p>Choose the agreed base in the adjustment currency. Applying copies the rounded amount into the field above, where you can edit it. Later fare changes do not recalculate it. The saved voucher records the reviewed amount.</p>
    <div className="grid gap-3 sm:grid-cols-3">
      <label>Adjustment<select className={control} value={target} onChange={event => { setTarget(event.target.value as PercentageTarget); setBase(""); setApplied(null); }}>{percentageTargets.map(([key, label, side]) => <option key={key} value={key}>{label} ({side === "buying" ? buyingCurrency : sellingCurrency})</option>)}</select></label>
      <label>Agreed calculation base ({currency})<input className={control} inputMode="decimal" maxLength={20} value={base} onChange={event => { setBase(event.target.value); setApplied(null); }} /></label>
      <label>Percentage (0–100)<input className={control} inputMode="decimal" maxLength={8} value={rate} onChange={event => { setRate(event.target.value); setApplied(null); }} /></label>
    </div>
    <p aria-live="polite">{amount === undefined ? error : `${currency} ${base} × ${rate}% = ${currency} ${amount}`}</p>
    <button type="button" disabled={amount === undefined} className="rounded border border-line px-3 py-2 disabled:opacity-50" onClick={apply}>Apply calculated amount</button>
    <p role="status">{applied !== null && applied === currentAmount ? `${choice[1]} set to ${currency} ${applied}.` : ""}</p>
  </details>;
}

export function emptyTicketPricing(): TicketPricingInput {
  return { baseFare: "", otherTaxes: "0", sellingBase: "", extraTaxes: [], fareCharge: { basis: "BASIC", amount: "0" }, buyingPsf: "0", partyCommission: "0", airlineCommission: "0", psf: "0", partyWithholding: "0", airlineWithholding: "0" };
}
export function SavedTicketPricing({ value, buyingCurrency, sellingCurrency }: { value: TicketPricingSnapshot; buyingCurrency: string; sellingCurrency: string }) {
  const rows = [["Basic fare", buyingCurrency, value.baseFare], ["Other taxes", buyingCurrency, value.otherTaxes], ...value.extraTaxes.map(tax => [tax.code, buyingCurrency, tax.amount]),
    ["Buying PSF", buyingCurrency, value.buyingPsf], ["Airline commission reduction", buyingCurrency, value.airlineCommission], ["Airline withholding price adjustment", buyingCurrency, value.airlineWithholding],
    ["Selling before adjustments", sellingCurrency, value.sellingBase], [`${value.fareCharge.basis === "BASIC" ? "Basic" : "Total"} fare charge`, sellingCurrency, value.fareCharge.amount], ["Selling PSF", sellingCurrency, value.psf], ["Party commission reduction", sellingCurrency, value.partyCommission], ["Party withholding price adjustment", sellingCurrency, value.partyWithholding]];
  return <details><summary>Saved reviewed price adjustments</summary><div className="overflow-x-auto"><table><thead><tr><th>Component</th><th>Currency</th><th>Amount</th></tr></thead><tbody>{rows.map(([label, currency, amount], index) => <tr key={index}><th scope="row">{label}</th><td>{currency}</td><td>{amount}</td></tr>)}</tbody></table></div></details>;
}
export function TicketPricingFields({ value, onChange, buyingCurrency, sellingCurrency }: { value: TicketPricingInput; onChange: (value: TicketPricingInput) => void; buyingCurrency: string; sellingCurrency: string }) {
  const control = "w-full rounded border border-line bg-white px-3 py-2";
  const fields = [
    ["baseFare", "Basic fare", buyingCurrency], ["otherTaxes", "Other taxes", buyingCurrency], ["sellingBase", "Selling before adjustments", sellingCurrency],
    ["buyingPsf", "Buying PSF", buyingCurrency], ["airlineCommission", "Airline commission reduction", buyingCurrency], ["airlineWithholding", "Agreed airline withholding adjustment", buyingCurrency],
    ["psf", "Selling PSF", sellingCurrency], ["partyCommission", "Party commission reduction", sellingCurrency], ["partyWithholding", "Agreed party withholding adjustment", sellingCurrency],
  ] as const;
  let summary = "Complete exact amounts to calculate the reviewed ticket prices.";
  try { const result = ticketPricing(value); summary = `Adjusted buying ${buyingCurrency} ${result.buying} · Adjusted selling ${sellingCurrency} ${result.selling}`; } catch { /* Incomplete controlled inputs remain editable. */ }
  return <fieldset className="space-y-3 rounded border border-line p-3 sm:col-span-2 xl:col-span-3"><legend>Reviewed ticket price adjustments</legend>
    <p>Enter agreed amounts in the stated currency. Withholding adjustments change this price; they do not file tax or confirm a tax payment. No statutory percentage is assumed.</p>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{fields.map(([field, label, currency]) => <label key={field}>{label} ({currency})<input className={control} inputMode="decimal" maxLength={20} required value={value[field]} onChange={event => onChange({ ...value, [field]: event.target.value })} /></label>)}
      <label>Fare charge basis<select className={control} value={value.fareCharge.basis} onChange={event => onChange({ ...value, fareCharge: { ...value.fareCharge, basis: event.target.value as "BASIC" | "TOTAL" } })}><option value="BASIC">Basic fare</option><option value="TOTAL">Total fare</option></select></label>
      <label>Agreed fare charge ({sellingCurrency})<input className={control} inputMode="decimal" maxLength={20} required value={value.fareCharge.amount} onChange={event => onChange({ ...value, fareCharge: { ...value.fareCharge, amount: event.target.value } })} /></label>
    </div>
    <PercentageEntry key={`${buyingCurrency}:${sellingCurrency}`} value={value} onChange={onChange} buyingCurrency={buyingCurrency} sellingCurrency={sellingCurrency} />
    <fieldset className="space-y-3"><legend>Additional buying tax codes ({buyingCurrency})</legend>{value.extraTaxes.map((tax, index) => <div className="grid gap-3 sm:grid-cols-3" key={index}>
      <label>Tax code {index + 1}<input className={control} pattern="[A-Z0-9]{1,10}" maxLength={10} required value={tax.code} onChange={event => onChange({ ...value, extraTaxes: value.extraTaxes.map((item, i) => i === index ? { ...item, code: event.target.value.toUpperCase() } : item) })} /></label>
      <label>Tax amount {index + 1} ({buyingCurrency})<input className={control} inputMode="decimal" maxLength={20} required value={tax.amount} onChange={event => onChange({ ...value, extraTaxes: value.extraTaxes.map((item, i) => i === index ? { ...item, amount: event.target.value } : item) })} /></label>
      <button type="button" className="rounded border border-line px-3 py-2" onClick={() => onChange({ ...value, extraTaxes: value.extraTaxes.filter((_, i) => i !== index) })}>Remove tax code {index + 1}</button>
    </div>)}<button type="button" disabled={value.extraTaxes.length >= 25} className="rounded border border-line px-3 py-2 disabled:opacity-50" onClick={() => onChange({ ...value, extraTaxes: [...value.extraTaxes, { code: "", amount: "0" }] })}>Add tax code</button></fieldset>
    <p aria-live="polite">{summary}</p>
  </fieldset>;
}
