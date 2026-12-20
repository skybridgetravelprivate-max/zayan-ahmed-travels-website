"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { foreignLinePricing } = require("./foreign-pricing.cjs");
const { foreignPartialAllocationPricing: price, readForeignPartialAllocationPricing: read } = require("./foreign-partial-allocation.cjs");
const quote = (amount, roe = "1.5", action = "MULTIPLY") => foreignLinePricing({ currency: "SAR", amount, roe, action });
const input = quotation => ({ quotation, allocatedNativeAmount: "0", allocatedBookedPKR: "0", nativeAmount: quotation.amount, roe: "2", direction: "RECEIPT" });
const cents = amount => BigInt(amount.replace(".", ""));
const money = value => `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;

test("partial receipts retain cumulative book cents and close both original balances exactly", () => {
  const quotation = quote("0.03");
  const first = price({ ...input(quotation), nativeAmount: "0.01" });
  assert.equal(first.bookedPKR, "0.02"); assert.equal(first.remainingBookedPKR, "0.03");
  const second = price({ ...input(quotation), nativeAmount: "0.01", allocatedNativeAmount: first.allocatedNativeAmount, allocatedBookedPKR: first.allocatedBookedPKR });
  assert.equal(second.bookedPKR, "0.01");
  // A standalone conversion would produce .02, which would over-clear the original.
  assert.equal(second.cashQuotation.baseAmount, "0.02"); assert.equal(second.gainPKR, "0.01");
  const last = price({ ...input(quotation), nativeAmount: "0.01", allocatedNativeAmount: second.allocatedNativeAmount, allocatedBookedPKR: second.allocatedBookedPKR });
  assert.equal(last.bookedPKR, "0.02"); assert.equal(last.remainingNativeAmount, "0.00"); assert.equal(last.remainingBookedPKR, "0.00"); assert.equal(last.complete, true);
  assert.equal(cents(first.bookedPKR) + cents(second.bookedPKR) + cents(last.bookedPKR), cents(quotation.baseAmount));
});

test("supplier payments invert receipt exchange gains without altering the allocation", () => {
  const raw = { ...input(quote("10", "75")), nativeAmount: "4", roe: "80" };
  const receipt = price(raw), payment = price({ ...raw, direction: "PAYMENT" });
  assert.equal(receipt.bookedPKR, "300.00"); assert.equal(receipt.actualPKR, "320.00");
  assert.equal(receipt.gainPKR, "20.00"); assert.equal(payment.lossPKR, "20.00");
  assert.equal(payment.remainingNativeAmount, "6.00"); assert.equal(payment.remainingBookedPKR, "450.00");
  const gain = price({ ...raw, direction: "PAYMENT", roe: "70" }); assert.equal(gain.gainPKR, "20.00");
});

test("original divide quotations retain their conversion action while new cash has its own rate", () => {
  const original = quote("1", "3", "DIVIDE");
  const first = price({ ...input(original), nativeAmount: "0.50" });
  assert.equal(first.bookedPKR, "0.17"); assert.equal(first.actualPKR, "1.00");
  const last = price({ ...input(original), nativeAmount: "0.50", allocatedNativeAmount: "0.50", allocatedBookedPKR: "0.17" });
  assert.equal(last.bookedPKR, "0.16"); assert.equal(last.remainingBookedPKR, "0.00");
  assert.equal(last.after.action, "DIVIDE"); assert.equal(last.cashQuotation.action, "MULTIPLY");
});

test("partitioned allocations close exact book totals across rates and rounding boundaries", () => {
  for (const action of ["MULTIPLY", "DIVIDE"]) for (const roe of ["0.33333333", "1.005", "1.5", "75.1234"]) for (const total of [3n, 7n, 19n, 101n]) {
    const quotation = quote(money(total), roe, action);
    if (quotation.baseAmount === "0.00") continue;
    let allocatedNativeAmount = "0.00", allocatedBookedPKR = "0.00", book = 0n;
    for (let done = 0n; done < total; done++) {
      const current = price({ ...input(quotation), allocatedNativeAmount, allocatedBookedPKR, nativeAmount: "0.01" });
      book += cents(current.bookedPKR); allocatedNativeAmount = current.allocatedNativeAmount; allocatedBookedPKR = current.allocatedBookedPKR;
      assert.equal(book + cents(current.remainingBookedPKR), cents(quotation.baseAmount));
      assert.equal(cents(current.allocatedNativeAmount) + cents(current.remainingNativeAmount), total);
    }
    assert.equal(book, cents(quotation.baseAmount));
  }
});

test("a complete allocation matches the existing full receipt calculation in every supported foreign currency", () => {
  const { quotationCurrencies } = require("./foreign-pricing.cjs");
  const { foreignSettlementPricing } = require("./foreign-settlement-pricing.cjs");
  for (const currency of quotationCurrencies.filter(value => value !== "PKR")) {
    for (const action of ["MULTIPLY", "DIVIDE"]) {
      const quotation = foreignLinePricing({ currency, amount: "100.25", roe: "75.1234", action });
      const raw = input(quotation), before = structuredClone(raw);
      const partial = price(raw);
      const full = foreignSettlementPricing({ currency, roe: raw.roe, lines: [{ lineId: "original", quotation }] });
      for (const key of ["nativeAmount", "bookedPKR", "gainPKR", "lossPKR"]) assert.equal(partial[key], full[key]);
      assert.equal(partial.actualPKR, full.receivedPKR);
      assert.equal(partial.complete, true);
      assert.equal(partial.remainingBookedPKR, "0.00");
      assert.deepEqual(raw, before);
    }
  }
});

test("allocation arithmetic preserves amounts beyond Number safe integer precision", () => {
  const quotation = quote("900719925474099.99", "1");
  const result = price({ ...input(quotation), allocatedNativeAmount: "900719925474099.98", allocatedBookedPKR: "900719925474099.98", nativeAmount: "0.01", roe: "1.5" });
  assert.equal(result.bookedPKR, "0.01"); assert.equal(result.actualPKR, "0.02"); assert.equal(result.allocatedBookedPKR, quotation.baseAmount); assert.equal(result.complete, true);
});

test("invalid history, over-allocation, tampered quotations and zero cash are rejected", () => {
  const valid = input(quote("1"));
  for (const change of [
    { nativeAmount: "0" }, { nativeAmount: "1.01" }, { nativeAmount: "-1" }, { nativeAmount: 1 }, { nativeAmount: "0.001" },
    { allocatedNativeAmount: "1" }, { allocatedNativeAmount: "0.50", allocatedBookedPKR: "0.74", nativeAmount: "0.50" },
    { allocatedBookedPKR: "0.01" }, { direction: "REFUND" }, { roe: "0" }, { roe: "0.00000001" },
    { extra: "ignored" }, { quotation: { ...valid.quotation, baseAmount: "1.49" } },
    { quotation: foreignLinePricing({ currency: "PKR", amount: "1", roe: "1", action: "MULTIPLY" }) },
    { quotation: quote("0") }, { quotation: quote("0.01", "0.00000001") },
  ]) assert.throws(() => price({ ...valid, ...change }));
  for (const raw of [null, [], true, "1"]) assert.throws(() => price(raw));
});

test("saved allocation proofs recompute every amount and reject modified, omitted or extra evidence", () => {
  const result = price({ ...input(quote("10", "75")), nativeAmount: "4", roe: "80" });
  assert.deepEqual(read(JSON.parse(JSON.stringify(result))), result);
  const reordered = Object.fromEntries(Object.entries(result).toReversed());
  assert.deepEqual(read(reordered), result);
  for (const field of ["bookedPKR", "actualPKR", "gainPKR", "lossPKR", "allocatedNativeAmount", "allocatedBookedPKR", "remainingNativeAmount", "remainingBookedPKR"]) {
    assert.throws(() => read({ ...result, [field]: "0.01" }));
  }
  for (const field of ["quotation", "before", "after", "cashQuotation"]) {
    assert.throws(() => read({ ...result, [field]: { ...result[field], baseAmount: "0.01" } }));
    assert.throws(() => read({ ...result, [field]: { ...result[field], hidden: true } }));
    const missing = { ...result }; delete missing[field]; assert.throws(() => read(missing));
  }
  for (const change of [{ version: 2 }, { basis: "PROPORTIONAL_FLOAT" }, { direction: "PAYMENT" }, { complete: true }, { extra: true }, { nativeAmount: "4.01" }]) assert.throws(() => read({ ...result, ...change }));
  for (const raw of [undefined, null, [], 1]) assert.throws(() => read(raw));
});
