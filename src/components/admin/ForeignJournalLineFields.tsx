"use client";
import { quotationCurrencies, type ForeignLineInput } from "../../../backend/packages/config/foreign-pricing.cjs";

export function ForeignJournalLineFields({ value, onChange }: { value: ForeignLineInput; onChange: (value: ForeignLineInput) => void }) {
  const control = "w-full rounded border border-line bg-white px-3 py-2";
  return <fieldset className="grid gap-3 rounded border border-line p-3 sm:col-span-2 xl:col-span-4 sm:grid-cols-4"><legend>Original currency amount</legend>
    <label>Currency<select className={control} value={value.currency} onChange={e => onChange({ ...value, currency: e.target.value, ...(e.target.value === "PKR" ? { roe: "1" } : {}) })}>{quotationCurrencies.map(code => <option key={code} value={code}>{code}</option>)}</select></label>
    <label>Original amount<input className={control} required inputMode="decimal" maxLength={20} value={value.amount} onChange={e => onChange({ ...value, amount: e.target.value })} /></label>
    <label>Conversion<select className={control} value={value.action} onChange={e => onChange({ ...value, action: e.target.value as ForeignLineInput["action"] })}><option value="MULTIPLY">Multiply</option><option value="DIVIDE">Divide</option></select></label>
    <label>ROE<input className={control} required inputMode="decimal" maxLength={18} readOnly={value.currency === "PKR"} value={value.roe} onChange={e => onChange({ ...value, roe: e.target.value })} /></label>
    <p className="sm:col-span-4">PKR = original amount multiplied or divided by the entered ROE, rounded half up. This records the stated currency balance; it does not allocate an invoice receipt or transfer money.</p>
  </fieldset>;
}
