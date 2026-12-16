"use client";

import { quotationCurrencies, type ForeignPricingInput } from "../../../backend/packages/config/foreign-pricing.cjs";

/** Quotation controls only; the shared integer converter supplies all arithmetic. */
export function QuotationCurrencyFields({ value, onChange, label, readOnlyAmounts = false }: { value: ForeignPricingInput; onChange: (value: ForeignPricingInput) => void; label: string; readOnlyAmounts?: boolean }) {
  const control = "w-full rounded border border-line bg-white px-3 py-2";
  return <div className="space-y-3 sm:col-span-2 xl:col-span-3"><p>ROE is PKR per quotation unit. Final buying/selling quotations include all agreed adjustments. Ledger and receipts remain PKR; conversion rounds once, half up.</p>{(["buying", "selling"] as const).map(side => <fieldset key={side} className="grid gap-3 rounded border border-line p-3 sm:grid-cols-3"><legend>{label} {side} quotation</legend>
    <label>{label} {side} currency<select className={control} value={value[side].currency} onChange={e => onChange({ ...value, [side]: { ...value[side], currency: e.target.value, ...(e.target.value === "PKR" ? { roe: "1" } : {}) } })}>{quotationCurrencies.map(code => <option key={code} value={code}>{code}</option>)}</select></label>
    <label>{label} {side} quotation amount<input className={control} inputMode="decimal" maxLength={20} required readOnly={readOnlyAmounts} value={value[side].amount} onChange={e => onChange({ ...value, [side]: { ...value[side], amount: e.target.value } })} /></label>
    <label>{label} {side} ROE<input className={control} inputMode="decimal" maxLength={18} required readOnly={value[side].currency === "PKR"} value={value[side].roe} onChange={e => onChange({ ...value, [side]: { ...value[side], roe: e.target.value } })} /></label>
  </fieldset>)}</div>;
}
