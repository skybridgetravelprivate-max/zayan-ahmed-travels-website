import { readForeignPartialAllocationPricing, type ForeignPartialAllocationPricing } from "../../backend/packages/config/foreign-partial-allocation.cjs";
export const partialReference = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v);
export const partialText = (v: unknown, max = 200): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
export const partialDate = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
type MoneyProof = { calculation: ForeignPartialAllocationPricing; currency: string; nativeAmount: string; bookedPKR: string; gainPKR: string; lossPKR: string; remainingNativeAmount: string; remainingBookedPKR: string; complete: boolean };
export function verifyPartialMoney(r: MoneyProof, direction: "RECEIPT" | "PAYMENT", actualPKR: unknown) {
  const p = readForeignPartialAllocationPricing(r.calculation);
  if (p.direction !== direction || r.currency !== p.quotation.currency || r.nativeAmount !== p.nativeAmount || r.bookedPKR !== p.bookedPKR || actualPKR !== p.actualPKR || r.gainPKR !== p.gainPKR || r.lossPKR !== p.lossPKR || r.remainingNativeAmount !== p.remainingNativeAmount || r.remainingBookedPKR !== p.remainingBookedPKR || r.complete !== p.complete) throw new Error("Saved native, cash and remaining amounts do not reconcile.");
  return p;
}
