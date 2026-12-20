import { verifiedSupplierPartialCandidates, type SupplierPartialCandidates, type SavedSupplierPartial } from "./supplier-foreign-partial";
import { partialReference as id, partialText as text, partialDate as date, verifyPartialMoney } from "./foreign-partial-common";
export type CustomerPartialCandidates = Omit<SupplierPartialCandidates, "supplier" | "paidCurrency"> & { customer: string; receivedCurrency: "PKR" };
export function verifiedCustomerPartialCandidates(raw: unknown, currency: string): CustomerPartialCandidates {
  const r = raw as CustomerPartialCandidates;
  if (!r || r.receivedCurrency !== "PKR" || !text(r.customer, 500)) throw new Error("Customer balances could not be verified.");
  // Original-quotation and residual boundaries are identical for receivables and payables.
  verifiedSupplierPartialCandidates({ ...r, supplier: r.customer, paidCurrency: r.receivedCurrency }, currency);
  return r;
}
export type SavedCustomerPartial = Omit<SavedSupplierPartial, "supplierId" | "supplier" | "paidPKR" | "paymentNo"> & { customerId: string; customer: string; receivedPKR: string; receiptNo: string; receiptId: string };
export function verifiedCustomerPartial(raw: unknown): SavedCustomerPartial {
  const r = raw as SavedCustomerPartial;
  if (!r || typeof r.id !== "string" || !/^fpr_[a-f0-9]{64}$/.test(r.id) || ![r.customerId, r.branchId, r.lineId, r.receiptId].every(id) || !text(r.settlementNumber) || !text(r.customer, 500) || !text(r.reference) || !text(r.receiptNo) || !date(r.date) || !["CASH", "BANK"].includes(r.method)) throw new Error("Customer receipt is unconfirmed; check its saved submission.");
  verifyPartialMoney(r, "RECEIPT", r.receivedPKR);
  return r;
}
