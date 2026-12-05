import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { bookingTotals } from "./booking-totals";

test("booking arithmetic retains cents beyond binary number precision", () => {
  const total = bookingTotals({ sellingPrice: "900719925474099.99", cost: "900719925474099.98", tax: "0.01", paid: "0.01" });
  assert.equal(total.net.toFixed(2), "900719925474100.00");
  assert.equal(total.cost.toFixed(2), "900719925474099.98");
  assert.equal(total.balance.toFixed(2), "900719925474099.99");
  assert.equal(total.profit.toFixed(2), "0.02");
  const cents = bookingTotals({ sellingPrice: "0.10", tax: "0.20", cost: "0.20", commission: "0.01" });
  assert.equal(cents.net.toFixed(2), "0.30");
  assert.equal(cents.profit.toFixed(2), "0.09");
});

test("booking validation preserves overpayment tolerance and rejects invalid precision/range", () => {
  assert.equal(bookingTotals({ sellingPrice: "1", paid: "1.50", cost: "2" }).balance.toFixed(2), "0.00");
  assert.equal(bookingTotals({ sellingPrice: "1", cost: "2" }).profit.toFixed(2), "-1.00");
  for (const input of [
    { sellingPrice: "1", paid: "1.51" }, { cost: "0.001" }, { cost: -1 },
    { sellingPrice: "9999999999999999.99", tax: "0.01" },
    { sellingPrice: 900719925474099.99 }, { cost: true },
    { sellingPrice: "1", discount: "2" },
    { cost: "9999999999999999.99", commission: "0.01" },
  ]) assert.throws(() => bookingTotals(input));
});
