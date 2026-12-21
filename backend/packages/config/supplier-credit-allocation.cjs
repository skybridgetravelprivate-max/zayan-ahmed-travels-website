"use strict";
const { foreignLinePricing, readForeignLinePricing } = require("./foreign-pricing.cjs");
const { foreignPartialAllocationPricing, readForeignPartialAllocationPricing } = require("./foreign-partial-allocation.cjs");
const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
const cents = value => {
  if (typeof value !== "string" || !/^\d{1,16}(?:\.\d{1,2})?$/.test(value)) throw Error("Enter an exact PKR amount");
  const [whole,fraction=""] = value.split(".");
  return BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0"));
};
const format = value => `${value/100n}.${String(value%100n).padStart(2,"0")}`;

// PKR returns deliberately have their own path. Foreign settlement rules stay unchanged.
function supplierCreditAllocationPricing(raw) {
  const q = raw && readForeignLinePricing(raw.quotation);
  if (!q || q.currency !== "PKR") return foreignPartialAllocationPricing(raw);
  const keys = ["quotation","allocatedNativeAmount","allocatedBookedPKR","nativeAmount","roe","direction"];
  if (Object.keys(raw).some(k => !keys.includes(k)) || raw.direction !== "RECEIPT" || raw.roe !== "1" || q.roe !== "1" || q.action !== "MULTIPLY" || q.amount !== q.baseAmount) throw Error("PKR supplier returns use an exact one-to-one rate");
  const original = cents(q.amount), prior = cents(raw.allocatedNativeAmount), priorBooked = cents(raw.allocatedBookedPKR), amount = cents(raw.nativeAmount);
  if (amount <= 0n || prior !== priorBooked || prior+amount > original) throw Error("Supplier return exceeds the remaining PKR credit");
  const quote = value => foreignLinePricing({ currency:"PKR", amount:format(value), roe:"1", action:"MULTIPLY" });
  const before=quote(prior),after=quote(prior+amount),cashQuotation=quote(amount);
  return { version:1,basis:"CUMULATIVE_ORIGINAL_CONVERSION",direction:"RECEIPT",quotation:q,before,after,cashQuotation,
    nativeAmount:format(amount),bookedPKR:format(amount),actualPKR:format(amount),gainPKR:"0.00",lossPKR:"0.00",
    allocatedNativeAmount:after.amount,allocatedBookedPKR:after.baseAmount,remainingNativeAmount:format(original-prior-amount),remainingBookedPKR:format(original-prior-amount),complete:prior+amount===original };
}
function readSupplierCreditAllocationPricing(raw) {
  const q=raw && readForeignLinePricing(raw.quotation);
  if (!q || q.currency !== "PKR") return readForeignPartialAllocationPricing(raw);
  const before=readForeignLinePricing(raw.before),cash=readForeignLinePricing(raw.cashQuotation);
  if (!before || !cash) throw Error("Supplier return proof is incomplete");
  const result=supplierCreditAllocationPricing({ quotation:q,allocatedNativeAmount:before.amount,allocatedBookedPKR:before.baseAmount,nativeAmount:raw.nativeAmount,roe:cash.roe,direction:raw.direction });
  if (canonical(raw)!==canonical(result)) throw Error("Saved PKR supplier return does not reconcile");
  return result;
}
module.exports={supplierCreditAllocationPricing,readSupplierCreditAllocationPricing};
