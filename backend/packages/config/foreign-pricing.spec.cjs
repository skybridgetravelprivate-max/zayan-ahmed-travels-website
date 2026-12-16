const test = require("node:test");
const assert = require("node:assert/strict");
const { foreignPricing, readForeignPricing } = require("./foreign-pricing.cjs");
const price = (amount, roe, currency = "SAR") => ({ currency, amount, roe });
const parse = (amount, roe) => foreignPricing({ buying: price(amount, roe), selling: price("0", "1", "PKR") }).buying;
test("independent buying/selling conversion matches the observed non-tie example", () => {
  const result = foreignPricing({ buying: price("100.25", "75.1234"), selling: price("200.1", "76.1", "USD") });
  assert.equal(result.buying.baseAmount, "7531.12");
  assert.equal(result.selling.baseAmount, "15227.61");
  assert.equal(result.selling.amount, "200.10");
  assert.equal(result.rounding, "HALF_UP");
  assert.deepEqual(readForeignPricing(JSON.parse(JSON.stringify(result))), result);
  assert.equal(readForeignPricing(null), null);
  assert.throws(() => readForeignPricing({ ...result, version: 2 }));
  assert.throws(() => readForeignPricing({ ...result, buying: { ...result.buying, baseAmount: "1.00" } }));
});
test("exact decimal ties, tiny values, zero and maximum money avoid binary rounding", () => {
  for (const [amount, rate, expected] of [["1", "1.005", "1.01"], ["1", "2.675", "2.68"], ["0.10", "0.2", "0.02"], ["0", "1", "0.00"], ["9999999999999999.99", "1", "9999999999999999.99"], ["0.01", "0.49999999", "0.00"], ["0.01", "0.5", "0.01"]]) assert.equal(parse(amount, rate).baseAmount, expected);
  assert.equal(parse("01.2", "075.10000000").roe, "75.1");
  assert.equal(parse("1", "10").roe, "10");
});
test("reject malformed, forged, imprecise, negative, zero-rate and overflowing conversions", () => {
  const valid = { buying: price("1", "1"), selling: price("2", "1") };
  for (const input of [null, [], {}, { ...valid, version: 1 }, { ...valid, buying: { ...valid.buying, baseAmount: "10" } }, { ...valid, buying: price("1", "2", "PKR") }, { ...valid, buying: price("1", "1", "unknown") }]) assert.throws(() => foreignPricing(input));
  for (const amount of [1, "", "-1", ".2", "1e2", "1.001", "99999999999999999"]) assert.throws(() => parse(amount, "1"));
  for (const rate of [1, "0", "-1", "1e2", "0.000000001", "1000000000", "Infinity"]) assert.throws(() => parse("1", rate));
  assert.throws(() => parse("9999999999999999.99", "1.00000001"));
});
