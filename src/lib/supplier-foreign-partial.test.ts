import test from "node:test";
import assert from "node:assert/strict";
import { foreignLinePricing } from "../../backend/packages/config/foreign-pricing.cjs";
import { foreignPartialAllocationPricing } from "../../backend/packages/config/foreign-partial-allocation.cjs";
import { verifiedSupplierPartial, verifiedSupplierPartialCandidates } from "./supplier-foreign-partial";

const quotation = foreignLinePricing({ currency: "SAR", amount: "10", roe: "75", action: "MULTIPLY" });
const calculation = foreignPartialAllocationPricing({ quotation, allocatedNativeAmount: "0", allocatedBookedPKR: "0", nativeAmount: "4", roe: "80", direction: "PAYMENT" });
const row = { lineId: "original", reference: "invoice", source: "serviceInvoiceId", date: "2067-01-01T00:00:00.000Z", quotation, allocatedNativeAmount: "4.00", allocatedBookedPKR: "300.00", remainingNativeAmount: "6.00", remainingBookedPKR: "450.00", reviewToken: "a".repeat(64) };
const candidates = { supplier: "Supplier", branch: "Branch", currency: "SAR", paidCurrency: "PKR", excluded: 0, rows: [row] };
const saved = { id: "sfp_" + "a".repeat(64), settlementNumber: "FXPART-1", date: "2067-01-02T00:00:00.000Z", supplierId: "supplier", branchId: "branch", lineId: "original", supplier: "Supplier", reference: "invoice", currency: "SAR", nativeAmount: calculation.nativeAmount, bookedPKR: calculation.bookedPKR, paidPKR: calculation.actualPKR, gainPKR: calculation.gainPKR, lossPKR: calculation.lossPKR, remainingNativeAmount: calculation.remainingNativeAmount, remainingBookedPKR: calculation.remainingBookedPKR, complete: calculation.complete, method: "BANK", paymentNo: "PAY-1", calculation };

test("supplier partial candidate validation reconciles native and booked residuals against original quote", () => {
  assert.deepEqual(verifiedSupplierPartialCandidates(candidates, "SAR"), candidates);
  for (const change of [{ remainingNativeAmount: "7.00" }, { remainingBookedPKR: "449.99" }, { allocatedBookedPKR: "299.99" }, { allocatedNativeAmount: "4.01" }, { reviewToken: "bad" }, { date: "bad" }, { lineId: "../original" }, { source: "unknown" }, { quotation: { ...quotation, baseAmount: "1.00" } }]) assert.throws(() => verifiedSupplierPartialCandidates({ ...candidates, rows: [{ ...row, ...change }] }, "SAR"));
  assert.throws(() => verifiedSupplierPartialCandidates({ ...candidates, rows: [row, row] }, "SAR"));
  assert.throws(() => verifiedSupplierPartialCandidates(candidates, "USD"));
  assert.throws(() => verifiedSupplierPartialCandidates({ ...candidates, currency: "UNKNOWN", rows: [] }, "UNKNOWN"));
});

test("supplier partial confirmations recompute original, cash, exchange difference and remaining evidence", () => {
  assert.deepEqual(verifiedSupplierPartial(saved), saved);
  for (const change of [{ paidPKR: "321.00" }, { nativeAmount: "5.00" }, { gainPKR: "20.00" }, { remainingNativeAmount: "0.00" }, { bookedPKR: "750.00" }, { complete: true }, { currency: "USD" }, { supplierId: "../supplier" }, { method: "CREDIT" }, { date: "bad" }, { id: "sfs_" + "a".repeat(64) }, { calculation: { ...calculation, actualPKR: "321.00" } }]) assert.throws(() => verifiedSupplierPartial({ ...saved, ...change }));
});

test("a valid zero-booked final native residual retains actual cash and exchange loss", () => {
  const original = foreignLinePricing({ currency: "SAR", amount: "0.04", roe: "0.5", action: "MULTIPLY" });
  const final = foreignPartialAllocationPricing({ quotation: original, allocatedNativeAmount: "0.03", allocatedBookedPKR: "0.02", nativeAmount: "0.01", roe: "1", direction: "PAYMENT" });
  const value = { ...saved, calculation: final, nativeAmount: final.nativeAmount, bookedPKR: final.bookedPKR, paidPKR: final.actualPKR, gainPKR: final.gainPKR, lossPKR: final.lossPKR, remainingNativeAmount: final.remainingNativeAmount, remainingBookedPKR: final.remainingBookedPKR, complete: final.complete };
  assert.equal(verifiedSupplierPartial(value).bookedPKR, "0.00");
  assert.equal(final.lossPKR, "0.01"); assert.equal(final.complete, true);
});
