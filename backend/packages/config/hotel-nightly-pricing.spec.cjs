"use strict";
const assert = require("node:assert/strict"), test = require("node:test");
const { hotelNightlyPricing, readHotelNightlyPricing } = require("./hotel-nightly-pricing.cjs");
const quote = { buying: { currency: "SAR", amount: "0.01", roe: "1.5" }, selling: { currency: "USD", amount: "0.02", roe: "1.5" } };
test("hotel row aggregates native nights and rooms before conversion and allocates exact cents", () => {
  const row = hotelNightlyPricing(quote, 3, 2);
  assert.equal(row.quotation.buying.amount, "0.06"); assert.equal(row.quotation.buying.baseAmount, "0.09");
  assert.equal(row.quotation.selling.baseAmount, "0.18"); assert.deepEqual(row.roomCosts, ["0.05", "0.04"]); assert.deepEqual(row.roomSelling, ["0.09", "0.09"]);
  assert.deepEqual(readHotelNightlyPricing(JSON.parse(JSON.stringify(row)), 3, 2), row);
});
test("hotel quotation rejects allocation tampering, inconsistent rates, zero-converted obligations and bounds", () => {
  const row = hotelNightlyPricing(quote, 3, 2);
  for (const bad of [{ ...row, roomCosts: ["0.04", "0.05"] }, { ...row, quotation: { ...row.quotation, buying: { ...row.quotation.buying, roe: "2" } } }, { ...row, version: 2 }]) assert.throws(() => readHotelNightlyPricing(bad, 3, 2));
  assert.throws(() => hotelNightlyPricing(quote, 0, 2)); assert.throws(() => hotelNightlyPricing(quote, 367, 2)); assert.throws(() => hotelNightlyPricing(quote, 3, 21));
  assert.throws(() => hotelNightlyPricing({ ...quote, buying: { ...quote.buying, roe: "0.01" } }, 1, 1));
});
