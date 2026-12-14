"use strict";

// Pure integer arithmetic shared by browser previews and authoritative posting.
// These are recorded quotation codes, not an exchange-rate feed or foreign ledger.
const quotationCurrencies = Object.freeze(["PKR", "SAR", "AED", "USD", "GBP", "QTR", "INR"]);
const MAX_CENTS = 999999999999999999n;
function object(value, fields) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) throw new Error("Invalid foreign pricing fields");
}
function side(raw, action = "MULTIPLY") {
  object(raw, ["currency", "amount", "roe"]);
  if (!quotationCurrencies.includes(raw.currency)) throw new Error("Select a supported quotation currency");
  if (typeof raw.amount !== "string" || raw.amount.length > 20 || !/^\d{1,16}(?:\.\d{1,2})?$/.test(raw.amount)) throw new Error("Use an exact foreign amount with up to two decimal places");
  if (typeof raw.roe !== "string" || raw.roe.length > 18 || !/^\d{1,9}(?:\.\d{1,8})?$/.test(raw.roe)) throw new Error("Use a positive ROE with up to eight decimal places");
  const [whole, fraction = ""] = raw.amount.split(".");
  const amountCents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  const [rateWhole, rateFraction = ""] = raw.roe.split(".");
  const rate = BigInt(rateWhole) * 100000000n + BigInt(rateFraction.padEnd(8, "0"));
  if (amountCents > MAX_CENTS || rate <= 0n || (raw.currency === "PKR" && rate !== 100000000n)) throw new Error("Amount or ROE is outside the permitted range");
  // Round the final converted amount once, half up, without binary floats.
  const baseCents = action === "DIVIDE" ? (amountCents * 100000000n + rate / 2n) / rate : (amountCents * rate + 50000000n) / 100000000n;
  if (baseCents > MAX_CENTS) throw new Error("Converted PKR amount is outside the permitted range");
  const format = value => `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
  const decimalRate = `${rate / 100000000n}.${String(rate % 100000000n).padStart(8, "0")}`.replace(/\.?0+$/, "");
  return { currency: raw.currency, amount: format(amountCents), roe: decimalRate, baseAmount: format(baseCents) };
}
function foreignPricing(raw) {
  object(raw, ["buying", "selling"]);
  return { version: 1, baseCurrency: "PKR", rounding: "HALF_UP", buying: side(raw.buying), selling: side(raw.selling) };
}
function readForeignPricing(raw) {
  if (raw === null || raw === undefined) return null;
  object(raw, ["version", "baseCurrency", "rounding", "buying", "selling"]);
  if (raw.version !== 1 || raw.baseCurrency !== "PKR" || raw.rounding !== "HALF_UP") throw new Error("Unsupported saved foreign pricing");
  for (const value of [raw.buying, raw.selling]) object(value, ["currency", "amount", "roe", "baseAmount"]);
  const input = value => ({ currency: value.currency, amount: value.amount, roe: value.roe });
  const result = foreignPricing({ buying: input(raw.buying), selling: input(raw.selling) });
  if (raw.buying.baseAmount !== result.buying.baseAmount || raw.selling.baseAmount !== result.selling.baseAmount) throw new Error("Saved conversion does not reconcile");
  return result;
}
function foreignLinePricing(raw) {
  object(raw, ["currency", "amount", "roe", "action"]);
  if (!["MULTIPLY", "DIVIDE"].includes(raw.action)) throw new Error("Choose multiply or divide conversion");
  return { version: 1, action: raw.action, ...side({ currency: raw.currency, amount: raw.amount, roe: raw.roe }, raw.action) };
}
function readForeignLinePricing(raw) {
  if (raw === null || raw === undefined) return null;
  object(raw, ["version", "currency", "amount", "roe", "action", "baseAmount"]);
  if (raw.version !== 1) throw new Error("Unsupported saved foreign journal quotation");
  const result = foreignLinePricing({ currency: raw.currency, amount: raw.amount, roe: raw.roe, action: raw.action });
  if (raw.baseAmount !== result.baseAmount) throw new Error("Saved foreign journal conversion does not reconcile");
  return result;
}
module.exports = { quotationCurrencies, foreignPricing, readForeignPricing, foreignLinePricing, readForeignLinePricing };
