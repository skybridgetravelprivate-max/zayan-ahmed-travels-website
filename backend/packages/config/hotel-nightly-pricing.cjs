"use strict";
const { foreignPricing, readForeignPricing } = require("./foreign-pricing.cjs");
const cents = value => BigInt(value.replace(".", ""));
const format = value => `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
function allocate(total, rooms) {
  const value = cents(total), count = BigInt(rooms), remainder = value % count;
  return Array.from({ length: rooms }, (_, index) => format(value / count + (BigInt(index) < remainder ? 1n : 0n)));
}
/** Reference preview: native nightly rate × nights × rooms, then convert once per row. */
function hotelNightlyPricing(raw, nights, rooms) {
  if (!Number.isInteger(nights) || nights < 1 || nights > 366 || !Number.isInteger(rooms) || rooms < 1 || rooms > 20) throw new Error("Invalid hotel quotation quantities");
  const normalized = foreignPricing(raw), units = BigInt(nights * rooms);
  const nightly = Object.fromEntries(["buying", "selling"].map(side => [side, { currency: normalized[side].currency, amount: normalized[side].amount, roe: normalized[side].roe }]));
  const quotation = foreignPricing(Object.fromEntries(["buying", "selling"].map(side => [side, { ...nightly[side], amount: format(cents(nightly[side].amount) * units) }])));
  if ([quotation.buying, quotation.selling].some(side => side.amount !== "0.00" && side.baseAmount === "0.00")) throw new Error("Each nonzero hotel row quotation must convert to at least PKR 0.01");
  return { version: 1, nightly, quotation, roomCosts: allocate(quotation.buying.baseAmount, rooms), roomSelling: allocate(quotation.selling.baseAmount, rooms) };
}
function readHotelNightlyPricing(raw, nights, rooms) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !["version", "nightly", "quotation", "roomCosts", "roomSelling"].includes(key)) || raw.version !== 1) throw new Error("Invalid saved hotel quotation");
  const result = hotelNightlyPricing(raw.nightly, nights, rooms);
  if (JSON.stringify(readForeignPricing(raw.quotation)) !== JSON.stringify(result.quotation) || JSON.stringify(raw.roomCosts) !== JSON.stringify(result.roomCosts) || JSON.stringify(raw.roomSelling) !== JSON.stringify(result.roomSelling)) throw new Error("Saved hotel quotation does not reconcile");
  return result;
}
module.exports = { hotelNightlyPricing, readHotelNightlyPricing };
