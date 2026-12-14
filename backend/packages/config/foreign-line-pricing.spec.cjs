"use strict";
const assert = require("node:assert/strict"), test = require("node:test");
const { foreignLinePricing, readForeignLinePricing } = require("./foreign-pricing.cjs");
test("foreign journal multiply/divide retains exact nominal cents and half-up conversion", () => {
  assert.equal(foreignLinePricing({ currency: "SAR", amount: "100.25", roe: "75.1234", action: "MULTIPLY" }).baseAmount, "7531.12");
  assert.equal(foreignLinePricing({ currency: "USD", amount: "1", roe: "8", action: "DIVIDE" }).baseAmount, "0.13");
  const large = foreignLinePricing({ currency: "USD", amount: "900719925474099.01", roe: "1", action: "DIVIDE" });
  assert.equal(large.baseAmount, "900719925474099.01"); assert.deepEqual(readForeignLinePricing(large), large);
  for (const raw of [{ ...large, baseAmount: "1.00" }, { ...large, version: 2 }]) assert.throws(() => readForeignLinePricing(raw));
  for (const raw of [{ currency: "USD", amount: "1", roe: "0", action: "DIVIDE" }, { currency: "PKR", amount: "1", roe: "2", action: "MULTIPLY" }, { currency: "USD", amount: "1.001", roe: "1", action: "MULTIPLY" }, { currency: "USD", amount: "1", roe: "1", action: "OTHER" }, large]) assert.throws(() => foreignLinePricing(raw));
});
