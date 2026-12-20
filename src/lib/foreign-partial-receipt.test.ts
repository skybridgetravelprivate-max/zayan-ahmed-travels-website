import test from "node:test";
import assert from "node:assert/strict";
import { foreignLinePricing } from "../../backend/packages/config/foreign-pricing.cjs";
import { foreignPartialAllocationPricing } from "../../backend/packages/config/foreign-partial-allocation.cjs";
import { verifiedCustomerPartial, verifiedCustomerPartialCandidates } from "./foreign-partial-receipt";

const quotation = foreignLinePricing({ currency: "SAR", amount: "10", roe: "75", action: "MULTIPLY" });
const calculation = foreignPartialAllocationPricing({ quotation, allocatedNativeAmount: "0", allocatedBookedPKR: "0", nativeAmount: "4", roe: "80", direction: "RECEIPT" });
const row = { lineId: "original", reference: "invoice", source: "serviceInvoiceId", date: "2067-01-01T00:00:00.000Z", quotation, allocatedNativeAmount: "4.00", allocatedBookedPKR: "300.00", remainingNativeAmount: "6.00", remainingBookedPKR: "450.00", reviewToken: "a".repeat(64) };
const candidates = { customer: "Customer", branch: "Branch", currency: "SAR", receivedCurrency: "PKR", excluded: 0, rows: [row] };
const saved = { id: "fpr_" + "a".repeat(64), settlementNumber: "FXPART-1", date: "2067-01-02T00:00:00.000Z", customerId: "customer", branchId: "branch", lineId: "original", customer: "Customer", reference: "invoice", currency: "SAR", nativeAmount: calculation.nativeAmount, bookedPKR: calculation.bookedPKR, receivedPKR: calculation.actualPKR, gainPKR: calculation.gainPKR, lossPKR: calculation.lossPKR, remainingNativeAmount: calculation.remainingNativeAmount, remainingBookedPKR: calculation.remainingBookedPKR, complete: calculation.complete, method: "BANK", receiptNo: "REC-1", receiptId: "receipt", calculation };

test("customer partial candidate validation reconciles native and booked residuals against original quote", () => {
  assert.deepEqual(verifiedCustomerPartialCandidates(candidates, "SAR"), candidates);
  for (const change of [{ remainingNativeAmount: "7.00" }, { remainingBookedPKR: "449.99" }, { allocatedBookedPKR: "299.99" }, { allocatedNativeAmount: "4.01" }, { reviewToken: "bad" }, { date: "bad" }, { lineId: "../original" }, { source: "unknown" }, { quotation: { ...quotation, baseAmount: "1.00" } }]) assert.throws(() => verifiedCustomerPartialCandidates({ ...candidates, rows: [{ ...row, ...change }] }, "SAR"));
  assert.throws(() => verifiedCustomerPartialCandidates({ ...candidates, rows: [row, row] }, "SAR"));
  assert.throws(() => verifiedCustomerPartialCandidates(candidates, "USD"));
  assert.throws(() => verifiedCustomerPartialCandidates({ ...candidates, currency: "UNKNOWN", rows: [] }, "UNKNOWN"));
});

test("customer partial confirmations recompute original, cash, exchange difference and remaining evidence", () => {
  assert.deepEqual(verifiedCustomerPartial(saved), saved);
  for (const change of [{ receivedPKR: "321.00" }, { nativeAmount: "5.00" }, { lossPKR: "20.00" }, { remainingNativeAmount: "0.00" }, { bookedPKR: "750.00" }, { complete: true }, { currency: "USD" }, { customerId: "../customer" }, { method: "CREDIT" }, { date: "bad" }, { id: "sfs_" + "a".repeat(64) }, { calculation: { ...calculation, actualPKR: "321.00" } }]) assert.throws(() => verifiedCustomerPartial({ ...saved, ...change }));
});

test("a valid zero-booked final native residual retains actual cash and exchange gain", () => {
  const original = foreignLinePricing({ currency: "SAR", amount: "0.04", roe: "0.5", action: "MULTIPLY" });
  const final = foreignPartialAllocationPricing({ quotation: original, allocatedNativeAmount: "0.03", allocatedBookedPKR: "0.02", nativeAmount: "0.01", roe: "1", direction: "RECEIPT" });
  const value = { ...saved, calculation: final, nativeAmount: final.nativeAmount, bookedPKR: final.bookedPKR, receivedPKR: final.actualPKR, gainPKR: final.gainPKR, lossPKR: final.gainPKR, remainingNativeAmount: final.remainingNativeAmount, remainingBookedPKR: final.remainingBookedPKR, complete: final.complete };
  assert.equal(verifiedCustomerPartial(value).bookedPKR, "0.00");
  assert.equal(final.gainPKR, "0.01"); assert.equal(final.complete, true);
});
