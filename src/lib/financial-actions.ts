import { readForeignPartialAllocationPricing } from "../../backend/packages/config/foreign-partial-allocation.cjs";
import { moneyCents } from "./accounting-money";

export type SavedFinancialAction = { id: string; action: "SUPPLIER_CREDIT_RECEIPT" | "CANCEL_PARTIAL_INVOICE"; reference: string; date: string; method: string; reason: string; branchId: string; amountPKR: string; evidence: Record<string, unknown> };
export function verifiedFinancialAction(raw: unknown, action: SavedFinancialAction["action"]): SavedFinancialAction {
  const r = raw as SavedFinancialAction;
  if (!r || !/^fac_[a-f0-9]{64}$/.test(r.id) || r.action !== action || typeof r.reference !== "string" || !Number.isFinite(Date.parse(r.date)) || !["CASH", "BANK"].includes(r.method) || typeof r.reason !== "string" || typeof r.amountPKR !== "string" || !/^\d{1,16}\.\d{2}$/.test(r.amountPKR) || !r.evidence || typeof r.evidence !== "object" || Array.isArray(r.evidence)) throw new Error("Financial confirmation is incomplete; check saved submission.");
  if (action === "SUPPLIER_CREDIT_RECEIPT") {
    const p = readForeignPartialAllocationPricing(r.evidence.calculation);
    if (p.direction !== "RECEIPT" || p.actualPKR !== r.amountPKR) throw new Error("Supplier return confirmation does not reconcile.");
  } else {
    const payouts = r.evidence.payouts as { actualPKR: string }[];
    if (!Array.isArray(payouts) || payouts.length > 100 || payouts.some(p => !p || typeof p.actualPKR !== "string" || !/^\d{1,16}\.\d{2}$/.test(p.actualPKR)) || payouts.reduce((sum,p) => sum + moneyCents(p.actualPKR), BigInt(0)) !== moneyCents(r.amountPKR)) throw new Error("Customer refund confirmation does not reconcile.");
  }
  return r;
}
