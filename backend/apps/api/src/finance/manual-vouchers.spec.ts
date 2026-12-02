import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { cashVoucherInput, voucherInput } from "./manual-vouchers";

const valid = { date: "2035-01-02", memo: "Synthetic voucher", lines: [{ accountId: "cash", debit: "900719925474099.01", credit: "0" }, { accountId: "equity", debit: "0", credit: "900719925474099.01" }] };
test("manual voucher preserves large decimal cents and normalizes equivalent inputs", () => {
  const result = voucherInput(valid);
  assert.equal(result.lines[0].debit, "900719925474099.01");
  assert.equal(result.lines[1].debit, "0.00");
});
test("manual voucher rejects invalid dates, unknown fields, unbalanced amounts and incomplete parties", () => {
  for (const body of [null, [], { ...valid, date: "2035-02-30" }, { ...valid, status: "POSTED" }, { ...valid, lines: [valid.lines[0]] }, { ...valid, lines: [valid.lines[0], { ...valid.lines[1], credit: "2" }] }, { ...valid, lines: [{ ...valid.lines[0], partyType: "customer" }, valid.lines[1]] }, { ...valid, lines: [{ ...valid.lines[0], debit: "-1" }, valid.lines[1]] }]) assert.throws(() => voucherInput(body));
});


test("cash voucher preserves gross equal payment/receipt legs and exact cents", () => {
  const result = cashVoucherInput({ date: "2035-01-02", memo: "Synthetic cash", lines: [
    { accountId: "expense", debit: "100.25", credit: "0" },
    { accountId: "equity", debit: "0", credit: "100.25" },
  ] }, "cash");
  assert.equal(result.lines.length, 4);
  assert.deepEqual(result.lines.filter(l => l.accountId === "cash").map(l => [l.debit, l.credit]), [["0.00", "100.25"], ["100.25", "0.00"]]);
  assert.throws(() => cashVoucherInput({ ...valid, lines: [{ accountId: "cash", debit: "1", credit: "0" }] }, "cash"));
  assert.throws(() => cashVoucherInput({ ...valid, lines: [{ accountId: "expense", debit: "1", credit: "1" }] }, "cash"));
});

test("bank entry expands payment and receipt against bank without using cash", () => {
  const result = cashVoucherInput({ date: "2035-01-02", memo: "Synthetic bank", lines: [{ accountId: "expense", debit: "0.10", credit: "0" }, { accountId: "equity", debit: "0", credit: "0.20" }] }, "bank", "bank");
  assert.deepEqual(result.lines.filter(l => l.accountId === "bank").map(l => [l.debit, l.credit]), [["0.00", "0.10"], ["0.20", "0.00"]]);
  assert.ok(result.lines.every(l => l.accountId !== "cash"));
  assert.throws(() => cashVoucherInput({ ...valid, lines: [{ accountId: "bank", debit: "1", credit: "0" }] }, "bank", "bank"));
});
