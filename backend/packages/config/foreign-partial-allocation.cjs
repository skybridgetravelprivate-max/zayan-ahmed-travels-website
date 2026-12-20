"use strict";

const { foreignLinePricing, readForeignLinePricing } = require("./foreign-pricing.cjs");
const MAX = 999999999999999999n;
function cents(value) {
  if (typeof value !== "string" || !/^\d{1,16}(?:\.\d{1,2})?$/.test(value)) throw new Error("Use exact nonnegative allocation amounts with at most two decimal places");
  const [whole, fraction = ""] = value.split(".");
  const result = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (result > MAX) throw new Error("Allocation amount exceeds the supported range");
  return result;
}
const format = value => `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;

/**
 * Calculation only; this does not authorize or post a partial settlement.
 * The caller must lock the original source and obtain both prior totals from
 * immutable allocations, never from client-supplied history.
 *
 * Booked portions are differences between cumulative original conversions.
 * In particular a portion is NOT a standalone original-rate quotation: its
 * PKR cents may differ from converting that portion on its own. Persist both
 * cumulative quotation proofs rather than fabricating a journal quotation.
 */
function foreignPartialAllocationPricing(raw) {
  const keys = ["quotation", "allocatedNativeAmount", "allocatedBookedPKR", "nativeAmount", "roe", "direction"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !keys.includes(key))) throw new Error("Invalid partial foreign allocation fields");
  const quotation = readForeignLinePricing(raw.quotation);
  if (!quotation || quotation.currency === "PKR" || !["RECEIPT", "PAYMENT"].includes(raw.direction)) throw new Error("Select an original foreign quotation and receipt or payment direction");
  const originalNative = cents(quotation.amount), originalBooked = cents(quotation.baseAmount);
  const priorNative = cents(raw.allocatedNativeAmount), priorBooked = cents(raw.allocatedBookedPKR), native = cents(raw.nativeAmount);
  if (originalNative === 0n || originalBooked === 0n || native === 0n || priorNative >= originalNative || priorNative + native > originalNative) throw new Error("Allocation must be positive and within the original open native balance");
  const originalAt = amount => foreignLinePricing({ currency: quotation.currency, amount: format(amount), roe: quotation.roe, action: quotation.action });
  const before = originalAt(priorNative), after = originalAt(priorNative + native);
  if (priorBooked !== cents(before.baseAmount)) throw new Error("Prior booked allocation does not reconcile with original cumulative conversion");
  const booked = cents(after.baseAmount) - priorBooked;
  const cashQuotation = foreignLinePricing({ currency: quotation.currency, amount: format(native), roe: raw.roe, action: "MULTIPLY" });
  const cash = cents(cashQuotation.baseAmount);
  if (cash === 0n) throw new Error("Positive native settlement must record a positive PKR cash amount");
  const gain = raw.direction === "RECEIPT" ? cash - booked : booked - cash;
  return {
    version: 1, basis: "CUMULATIVE_ORIGINAL_CONVERSION", direction: raw.direction,
    quotation, before, after, cashQuotation,
    nativeAmount: format(native), bookedPKR: format(booked), actualPKR: format(cash),
    gainPKR: format(gain > 0n ? gain : 0n), lossPKR: format(gain < 0n ? -gain : 0n),
    allocatedNativeAmount: after.amount, allocatedBookedPKR: after.baseAmount,
    remainingNativeAmount: format(originalNative - priorNative - native),
    remainingBookedPKR: format(originalBooked - cents(after.baseAmount)),
    complete: priorNative + native === originalNative,
  };
}

const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);

/** Recompute a saved proof before it is used in history, another allocation or a PDF. */
function readForeignPartialAllocationPricing(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.version !== 1 || raw.basis !== "CUMULATIVE_ORIGINAL_CONVERSION") throw new Error("Unsupported saved partial allocation");
  const before = readForeignLinePricing(raw.before), cash = readForeignLinePricing(raw.cashQuotation);
  if (!before || !cash) throw new Error("Partial allocation quotation evidence is missing");
  const result = foreignPartialAllocationPricing({
    quotation: raw.quotation, allocatedNativeAmount: before.amount, allocatedBookedPKR: before.baseAmount,
    nativeAmount: raw.nativeAmount, roe: cash.roe, direction: raw.direction,
  });
  if (canonical(result) !== canonical(raw)) throw new Error("Saved partial allocation does not reconcile");
  return result;
}

module.exports = { foreignPartialAllocationPricing, readForeignPartialAllocationPricing };
