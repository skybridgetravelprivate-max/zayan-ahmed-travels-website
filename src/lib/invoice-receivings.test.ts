import assert from "node:assert/strict";
import { test } from "node:test";
import { receiptBalance, receiptConfirmation, receiptSources } from "./invoice-receivings";

test("receipt balances require exact source and cent reconciliation including large values", () => {
  const row = { source: "hotelBookingId", sourceId: "hotel-a", currency: "PKR", total: "999999999999.99", paid: "0.01", outstanding: "999999999999.98", canReceive: true };
  assert.deepEqual(receiptBalance(row, "hotelBookingId", "hotel-a"), row);
  for (const change of [{ paid: "0.02" }, { sourceId: "other" }, { currency: "SAR" }, { total: 10 }, { paid: "0.001" }, { outstanding: "-0.01" }, { canReceive: "yes" }]) assert.throws(() => receiptBalance({ ...row, ...change }, "hotelBookingId", "hotel-a"));
  assert.throws(() => receiptBalance({ ...row, total: "1.00", paid: "1.00", outstanding: "0.00" }, "hotelBookingId", "hotel-a"));
});
test("receipt confirmation cannot clear recovery for a different invoice or amount", () => {
  for (const source of receiptSources) {
    const row = { id: "request_" + "a".repeat(64), receiptNo: "ZAT-REC-123", amount: "0.03", method: "CASH", ...Object.fromEntries(receiptSources.map(s => [s, s === source ? "invoice-a" : null])) };
    assert.equal(receiptConfirmation(row, source, "invoice-a", { amount: "0.03", method: "CASH" }).amount, "0.03");
    assert.throws(() => receiptConfirmation(row, source, "invoice-b"));
    assert.throws(() => receiptConfirmation(row, source, "invoice-a", { amount: "0.04", method: "CASH" }));
    assert.throws(() => receiptConfirmation(row, source, "invoice-a", { amount: "0.03", method: "BANK" }));
    assert.throws(() => receiptConfirmation({ ...row, [receiptSources.find(s => s !== source)!]: "other" }, source, "invoice-a"));
    assert.throws(() => receiptConfirmation({ ...row, amount: "0.00" }, source, "invoice-a"));
  }
});
