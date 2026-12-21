import test from "node:test";
import assert from "node:assert/strict";
import { verifiedFinancialAction } from "./financial-actions";
import { foreignPartialAllocationPricing } from "../../backend/packages/config/foreign-partial-allocation.cjs";
import { foreignLinePricing } from "../../backend/packages/config/foreign-pricing.cjs";
import { supplierCreditAllocationPricing, readSupplierCreditAllocationPricing } from "../../backend/packages/config/supplier-credit-allocation.cjs";

const base = { id: "fac_" + "a".repeat(64), reference: "Synthetic confirmation", branchId: "synthetic", date: "2003-01-04T00:00:00.000Z", reason: "Reviewed", method: "BANK" };
test("supplier return confirmation verifies real cash independently of credit cleared", () => {
  const calculation = foreignPartialAllocationPricing({ direction: "RECEIPT", quotation: foreignLinePricing({ currency: "SAR", amount: "6", roe: "75", action: "MULTIPLY" }), allocatedNativeAmount: "0.00", allocatedBookedPKR: "0.00", nativeAmount: "3", roe: "90" });
  const saved = { ...base, action: "SUPPLIER_CREDIT_RECEIPT", amountPKR: "270.00", evidence: { calculation } };
  assert.equal(verifiedFinancialAction(saved, "SUPPLIER_CREDIT_RECEIPT").amountPKR, "270.00");
  assert.throws(() => verifiedFinancialAction({ ...saved, amountPKR: "225.00" }, "SUPPLIER_CREDIT_RECEIPT"));
  assert.throws(() => verifiedFinancialAction({ ...saved, evidence: { calculation: { ...calculation, bookedPKR: "999.00" } } }, "SUPPLIER_CREDIT_RECEIPT"));
  assert.throws(() => verifiedFinancialAction(saved, "CANCEL_PARTIAL_INVOICE"));
});
test("cancellation confirmation sums all actual customer refunds including wholly unpaid cancellation", () => {
  const saved = { ...base, action: "CANCEL_PARTIAL_INVOICE", amountPKR: "4800.01", evidence: { payouts: [{ actualPKR: "4800.00" }, { actualPKR: "0.01" }], waivedPKR: "8750.00" } };
  assert.equal(verifiedFinancialAction(saved, "CANCEL_PARTIAL_INVOICE").amountPKR, "4800.01");
  assert.throws(() => verifiedFinancialAction({ ...saved, amountPKR: "4800.00" }, "CANCEL_PARTIAL_INVOICE"));
  assert.throws(() => verifiedFinancialAction({ ...saved, evidence: { payouts: [{ actualPKR: "1e3" }] } }, "CANCEL_PARTIAL_INVOICE"));
  assert.equal(verifiedFinancialAction({ ...saved, amountPKR: "0.00", evidence: { payouts: [] } }, "CANCEL_PARTIAL_INVOICE").amountPKR, "0.00");
});
test("PKR supplier returns preserve large cents, cumulative limits and saved confirmation", () => {
  const input = { direction: "RECEIPT", quotation: foreignLinePricing({ currency: "PKR", amount: "90071992547409.91", roe: "1", action: "MULTIPLY" }), allocatedNativeAmount: "0.00", allocatedBookedPKR: "0.00", nativeAmount: "90071992547409.90", roe: "1" };
  const first = supplierCreditAllocationPricing(input);
  assert.equal(first.actualPKR, "90071992547409.90"); assert.equal(first.remainingNativeAmount, "0.01");
  assert.deepEqual(readSupplierCreditAllocationPricing(first), first);
  const final = supplierCreditAllocationPricing({ ...input, allocatedNativeAmount: first.allocatedNativeAmount, allocatedBookedPKR: first.allocatedBookedPKR, nativeAmount: "0.01" });
  assert.equal(final.complete, true); assert.equal(final.remainingBookedPKR, "0.00");
  assert.throws(() => supplierCreditAllocationPricing({ ...input, roe: "2" }));
  assert.throws(() => supplierCreditAllocationPricing({ ...input, allocatedBookedPKR: "1.00" }));
  assert.throws(() => readSupplierCreditAllocationPricing({ ...first, actualPKR: "0.01" }));
  assert.equal(verifiedFinancialAction({ ...base, action: "SUPPLIER_CREDIT_RECEIPT", amountPKR: first.actualPKR, evidence: { calculation: first } }, "SUPPLIER_CREDIT_RECEIPT").amountPKR, first.actualPKR);
});
