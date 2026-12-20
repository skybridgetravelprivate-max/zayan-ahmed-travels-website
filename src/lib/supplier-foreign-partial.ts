import { readForeignLinePricing, quotationCurrencies, type ForeignLineSnapshot } from "../../backend/packages/config/foreign-pricing.cjs";
import { foreignPartialAllocationPricing, readForeignPartialAllocationPricing, type ForeignPartialAllocationPricing } from "../../backend/packages/config/foreign-partial-allocation.cjs";

const id = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v);
const text = (v: unknown, max = 200): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const date = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
export type SupplierPartialCandidate = { lineId: string; reference: string; source: string; date: string; quotation: ForeignLineSnapshot; allocatedNativeAmount: string; allocatedBookedPKR: string; remainingNativeAmount: string; remainingBookedPKR: string; reviewToken: string };
export type SupplierPartialCandidates = { supplier: string; branch: string; currency: string; paidCurrency: "PKR"; excluded: number; rows: SupplierPartialCandidate[] };
export function verifiedSupplierPartialCandidates(raw: unknown, currency: string): SupplierPartialCandidates {
  const r = raw as SupplierPartialCandidates;
  if (!r || !quotationCurrencies.includes(currency) || currency === "PKR" || r.currency !== currency || r.paidCurrency !== "PKR" || !text(r.supplier, 500) || !text(r.branch, 500) || !Number.isSafeInteger(r.excluded) || r.excluded < 0 || !Array.isArray(r.rows) || r.rows.length > 100 || new Set(r.rows.map(row => row?.lineId)).size !== r.rows.length) throw new Error("Original partial payment balances could not be verified.");
  for (const row of r.rows) {
    const q = readForeignLinePricing(row?.quotation);
    if (!row || !id(row.lineId) || !text(row.reference) || !["bookingId", "ticketSaleId", "hotelBookingId", "transportBookingId", "serviceInvoiceId"].includes(row.source) || !date(row.date) || !q || q.currency !== currency || q.currency === "PKR" || typeof row.reviewToken !== "string" || !/^[a-f0-9]{64}$/.test(row.reviewToken)) throw new Error("Partial payment source evidence requires review.");
    const p = foreignPartialAllocationPricing({ quotation: q, allocatedNativeAmount: row.allocatedNativeAmount, allocatedBookedPKR: row.allocatedBookedPKR, nativeAmount: row.remainingNativeAmount, roe: "1", direction: "PAYMENT" });
    if (!p.complete || p.bookedPKR !== row.remainingBookedPKR || p.before.amount !== row.allocatedNativeAmount || p.before.baseAmount !== row.allocatedBookedPKR) throw new Error("Remaining native and booked balances do not reconcile.");
  }
  return r;
}
export type SavedSupplierPartial = { id: string; settlementNumber: string; date: string; supplierId: string; branchId: string; lineId: string; supplier: string; reference: string; currency: string; nativeAmount: string; bookedPKR: string; paidPKR: string; gainPKR: string; lossPKR: string; remainingNativeAmount: string; remainingBookedPKR: string; complete: boolean; method: "CASH" | "BANK"; paymentNo: string; calculation: ForeignPartialAllocationPricing };
export function verifiedSupplierPartial(raw: unknown): SavedSupplierPartial {
  const r = raw as SavedSupplierPartial;
  if (!r || typeof r.id !== "string" || !/^sfp_[a-f0-9]{64}$/.test(r.id) || ![r.supplierId, r.branchId, r.lineId].every(id) || !text(r.settlementNumber) || !text(r.supplier) || !text(r.reference) || !text(r.paymentNo) || !date(r.date) || !["CASH", "BANK"].includes(r.method)) throw new Error("Partial supplier payment is unconfirmed; check its saved submission.");
  const p = readForeignPartialAllocationPricing(r.calculation);
  if (p.direction !== "PAYMENT" || r.currency !== p.quotation.currency || r.nativeAmount !== p.nativeAmount || r.bookedPKR !== p.bookedPKR || r.paidPKR !== p.actualPKR || r.gainPKR !== p.gainPKR || r.lossPKR !== p.lossPKR || r.remainingNativeAmount !== p.remainingNativeAmount || r.remainingBookedPKR !== p.remainingBookedPKR || r.complete !== p.complete) throw new Error("Saved partial supplier balances do not reconcile.");
  return r;
}
