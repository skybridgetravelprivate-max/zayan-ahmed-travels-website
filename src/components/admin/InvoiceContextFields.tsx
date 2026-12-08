"use client";
import { ReferenceInput } from "./ManagementWorkspace";

export function InvoiceContextFields({ disabled }: { disabled: boolean }) {
  return <fieldset disabled={disabled} className="mb-4 grid gap-3 rounded border border-line bg-white p-4 sm:grid-cols-3">
    <legend>Invoice references (optional)</legend>
    <label className="grid gap-1">Manual voucher number<input name="manualVoucherNo" maxLength={100} className="w-full rounded border border-line bg-white px-3 py-2" /></label>
    <ReferenceInput field={{ name: "consultantId", label: "Consultant", reference: "consultants", type: "String", required: false, nullable: true }} value="" disabled={disabled} />
    <ReferenceInput field={{ name: "shirkaId", label: "Shirka company", reference: "shirka", type: "String", required: false, nullable: true }} value="" disabled={disabled} />
  </fieldset>;
}
