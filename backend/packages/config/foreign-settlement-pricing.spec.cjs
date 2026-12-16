"use strict";
const assert = require("node:assert/strict"), test = require("node:test");
const { foreignLinePricing } = require("./foreign-pricing.cjs"), { foreignSettlementPricing } = require("./foreign-settlement-pricing.cjs");
const line = (lineId, amount, roe = "80") => ({ lineId, quotation: foreignLinePricing({ currency: "USD", amount, roe, action: "MULTIPLY" }) });
test("full quoted receivables preserve original book amounts and separately calculate explicit PKR cash and FX", () => {
  const rows = [line("b", "30", "85"), line("a", "70")];
  const gain = foreignSettlementPricing({ currency: "USD", roe: "90", lines: rows });
  assert.equal(gain.nativeAmount, "100.00"); assert.equal(gain.bookedPKR, "8150.00"); assert.equal(gain.receivedPKR, "9000.00"); assert.equal(gain.gainPKR, "850.00"); assert.equal(gain.lossPKR, "0.00");
  assert.equal(gain.allocations[0].quotation.roe, "80");
  const loss = foreignSettlementPricing({ currency: "USD", roe: "75", lines: rows }); assert.equal(loss.lossPKR, "650.00"); assert.equal(loss.gainPKR, "0.00");
  assert.deepEqual(foreignSettlementPricing({ currency: "USD", roe: "90", lines: rows.toReversed() }), gain);
});
test("settlement actual cash shares use cumulative conversion to retain every cent", () => {
  const result = foreignSettlementPricing({ currency: "USD", roe: "1.5", lines: [line("a", "0.01", "2"), line("b", "0.01", "2")] });
  assert.equal(result.receivedPKR, "0.03"); assert.deepEqual(result.allocations.map(row => row.receivedPKR), ["0.02", "0.01"]); assert.equal(result.bookedPKR, "0.04"); assert.equal(result.lossPKR, "0.01");
});
test("settlement refuses duplicate, mismatched, empty, malformed or zero cash lines", () => {
  const row = line("a", "1");
  for (const lines of [[], [row,row], [{ ...row, quotation: { ...row.quotation, currency: "SAR" } }], [{ ...row, quotation: { ...row.quotation, baseAmount: "1.00" } }]]) assert.throws(() => foreignSettlementPricing({ currency: "USD", roe: "1", lines }));
  assert.throws(() => foreignSettlementPricing({ currency: "PKR", roe: "1", lines: [row] }));
  assert.throws(() => foreignSettlementPricing({ currency: "USD", roe: "0.00000001", lines: [row] }));
});

test("unchanged ROE still retains original unit rounding and supports 100 original lines", () => {
  const rows = Array.from({length:100}, (_,i) => line(String(i).padStart(3,"0"), "0.01", "1.5"));
  const result = foreignSettlementPricing({currency:"USD",roe:"1.5",lines:rows});
  assert.equal(result.bookedPKR,"2.00"); assert.equal(result.receivedPKR,"1.50"); assert.equal(result.lossPKR,"0.50");
  assert.equal(result.allocations.reduce((sum,row)=>sum+Math.round(Number(row.receivedPKR)*100),0),150);
  assert.throws(()=>foreignSettlementPricing({currency:"USD",roe:"1.5",lines:[...rows,line("extra","0.01")]}));
});
