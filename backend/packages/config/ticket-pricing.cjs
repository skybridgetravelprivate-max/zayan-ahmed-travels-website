"use strict";

// Reviewed commercial price adjustments only. No statutory tax rates or tax-liability
// postings are inferred from the labels. Values retain their buying/selling units.
const MAX = 999999999999999999n;
const adjustments = Object.freeze(["buyingPsf", "partyCommission", "airlineCommission", "psf", "partyWithholding", "airlineWithholding"]);
function object(raw, fields) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !fields.includes(key))) throw new Error("Invalid ticket pricing fields");
}
function cents(value) {
  if (typeof value !== "string" || value.length > 20 || !/^\d{1,16}(?:\.\d{1,2})?$/.test(value)) throw new Error("Use exact nonnegative ticket amounts with at most two decimal places");
  const [whole, fraction = ""] = value.split(".");
  const number = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (number > MAX) throw new Error("Ticket amount exceeds the supported range");
  return number;
}
function format(value) {
  if (value < 0n || value > MAX) throw new Error("Ticket adjusted amount is outside the supported range");
  return `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
}
// An explicit entry aid: the caller chooses the base in the target currency.
// Persist the reviewed amount through ticketPricing; never infer a statutory rate.
function ticketPercentageAmount(base, percentage) {
  const amount = cents(base);
  if (typeof percentage !== "string" || !/^\d{1,3}(?:\.\d{1,4})?$/.test(percentage)) throw new Error("Use a percentage from 0 to 100 with at most four decimal places");
  const [whole, fraction = ""] = percentage.split(".");
  const rate = BigInt(whole) * 10000n + BigInt(fraction.padEnd(4, "0"));
  if (rate > 1000000n) throw new Error("Use a percentage from 0 to 100");
  return format((amount * rate + 500000n) / 1000000n);
}
function ticketPricing(raw) {
  object(raw, ["baseFare", "otherTaxes", "sellingBase", "extraTaxes", "fareCharge", ...adjustments]);
  const baseFare = cents(raw.baseFare), otherTaxes = cents(raw.otherTaxes), sellingBase = cents(raw.sellingBase);
  if (!Array.isArray(raw.extraTaxes) || raw.extraTaxes.length > 25) throw new Error("Use at most 25 extra tax-code amounts");
  const codes = new Set();
  const extraTaxes = raw.extraTaxes.map(tax => {
    object(tax, ["code", "amount"]);
    if (typeof tax.code !== "string" || !/^[A-Z0-9]{1,10}$/.test(tax.code) || codes.has(tax.code)) throw new Error("Use distinct recorded tax codes");
    codes.add(tax.code);
    return { code: tax.code, amount: format(cents(tax.amount)) };
  }).sort((a, b) => a.code.localeCompare(b.code));
  object(raw.fareCharge, ["basis", "amount"]);
  if (!["BASIC", "TOTAL"].includes(raw.fareCharge.basis)) throw new Error("Choose one fare-charge basis");
  const fareCharge = { basis: raw.fareCharge.basis, amount: format(cents(raw.fareCharge.amount)) };
  const values = Object.fromEntries(adjustments.map(key => [key, format(cents(raw[key]))]));
  const taxTotal = otherTaxes + extraTaxes.reduce((total, tax) => total + cents(tax.amount), 0n);
  const buying = baseFare + taxTotal + cents(values.buyingPsf) - cents(values.airlineCommission) + cents(values.airlineWithholding);
  const selling = sellingBase + cents(fareCharge.amount) + cents(values.psf) - cents(values.partyCommission) + cents(values.partyWithholding);
  return { version: 1, basis: "REVIEWED_PRICE_ADJUSTMENTS", baseFare: format(baseFare), otherTaxes: format(otherTaxes), sellingBase: format(sellingBase), extraTaxes, fareCharge, ...values, taxTotal: format(taxTotal), buying: format(buying), selling: format(selling) };
}
function readTicketPricing(raw) {
  if (raw == null) return null;
  object(raw, ["version", "basis", "baseFare", "otherTaxes", "sellingBase", "extraTaxes", "fareCharge", ...adjustments, "taxTotal", "buying", "selling"]);
  if (raw.version !== 1 || raw.basis !== "REVIEWED_PRICE_ADJUSTMENTS") throw new Error("Unsupported saved ticket pricing");
  const input = Object.fromEntries(["baseFare", "otherTaxes", "sellingBase", "extraTaxes", "fareCharge", ...adjustments].map(key => [key, raw[key]]));
  const snapshot = ticketPricing(input);
  for (const field of ["taxTotal", "buying", "selling"]) if (raw[field] !== snapshot[field]) throw new Error("Saved ticket pricing does not reconcile");
  return snapshot;
}
function customerTicketPricing(raw) {
  const value = readTicketPricing(raw);
  if (!value) return null;
  return { sellingBase: value.sellingBase, fareCharge: value.fareCharge, psf: value.psf, partyCommission: value.partyCommission, partyWithholding: value.partyWithholding, selling: value.selling };
}
module.exports = { ticketPricing, readTicketPricing, customerTicketPricing, ticketPercentageAmount };
