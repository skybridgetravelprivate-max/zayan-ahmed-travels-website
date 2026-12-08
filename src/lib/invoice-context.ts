export function invoiceContextPayload(form: FormData) {
  const text = (field: string) => String(form.get(field) || "").trim() || undefined;
  const value = { manualVoucherNo: text("manualVoucherNo"), consultantId: text("consultantId"), shirkaId: text("shirkaId") };
  return Object.values(value).some(Boolean) ? value : undefined;
}
