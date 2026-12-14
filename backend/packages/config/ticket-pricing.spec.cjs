"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { ticketPricing, readTicketPricing, customerTicketPricing } = require("./ticket-pricing.cjs");
const base = { baseFare: "10000", otherTaxes: "2000", sellingBase: "15000", extraTaxes: [], fareCharge: { basis: "BASIC", amount: "0" }, buyingPsf: "0", partyCommission: "0", airlineCommission: "0", psf: "0", partyWithholding: "0", airlineWithholding: "0" };
test("ticket reviewed adjustments reproduce observed independent contributions", () => {
  for (const [change, buying, selling] of [
    [{ fareCharge: { basis: "BASIC", amount: "1000" } }, "12000.00", "16000.00"],
    [{ fareCharge: { basis: "TOTAL", amount: "1200" } }, "12000.00", "16200.00"],
    [{ buyingPsf: "1000" }, "13000.00", "15000.00"],
    [{ partyCommission: "1000" }, "12000.00", "14000.00"],
    [{ airlineCommission: "1000" }, "11000.00", "15000.00"],
    [{ psf: "1000" }, "12000.00", "16000.00"],
  ]) { const value = ticketPricing({ ...base, ...change }); assert.equal(value.buying, buying); assert.equal(value.selling, selling); }
});
test("combined explicit withholding and tax-code prices are exact and unit independent", () => {
  const input = { ...base, fareCharge: { basis: "BASIC", amount: "750" }, buyingPsf: "1000", partyCommission: "600", airlineCommission: "400", psf: "1000", partyWithholding: "20", airlineWithholding: "30", extraTaxes: [{ code: "EMD", amount: "100" }, { code: "CC", amount: "200" }] };
  const value = ticketPricing(input);
  assert.equal(value.buying, "12930.00"); assert.equal(value.selling, "16170.00"); assert.equal(value.taxTotal, "2300.00");
  // Amounts are reviewed inputs, not a guessed tax rate or a stale percentage dependency.
  assert.equal(ticketPricing({ ...input, partyWithholding: "12", airlineWithholding: "12" }).selling, "16162.00");
  assert.deepEqual(readTicketPricing(value), value);
  const customer = customerTicketPricing(value);
  assert.doesNotMatch(JSON.stringify(customer), /buying|airline|baseFare|otherTaxes|taxTotal|extraTaxes/);
  assert.equal(customer.selling, "16170.00");
});
test("ticket pricing rejects negative outcomes, duplicate codes, unsupported rules and corrupted snapshots", () => {
  for (const change of [{ partyCommission: "999999" }, { airlineCommission: "999999" }, { partyWithholding: "0.001" }, { baseFare: 100 }, { partyRate: "2" }, { fareCharge: { basis: "BOTH", amount: "1" } }, { extraTaxes: [{ code: "CC", amount: "1" }, { code: "CC", amount: "2" }] }, { extraTaxes: [{ code: "bad/code", amount: "1" }] }]) assert.throws(() => ticketPricing({ ...base, ...change }));
  const saved = ticketPricing(base);
  for (const change of [{ version: 2 }, { basis: "TAX_LIABILITY" }, { buying: "1.00" }, { selling: "1.00" }, { taxTotal: "1.00" }, { hidden: true }]) assert.throws(() => readTicketPricing({ ...saved, ...change }));
  assert.equal(readTicketPricing(null), null); assert.equal(customerTicketPricing(null), null);
});
test("ticket pricing keeps large cents exact and fails aggregate overflow", () => {
  const value = ticketPricing({ ...base, baseFare: "900719925474099.99", otherTaxes: "0.01", sellingBase: "900719925474100.01" });
  assert.equal(value.buying, "900719925474100.00"); assert.equal(value.selling, "900719925474100.01");
  assert.throws(() => ticketPricing({ ...base, baseFare: "9999999999999999.99", otherTaxes: "0.01" }));
});
