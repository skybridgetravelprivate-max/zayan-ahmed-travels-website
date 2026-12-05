import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { serviceVoucherInput } from "./service-vouchers";

const valid = { date: "2035-01-02", customerId: "customer", supplierId: "supplier", tax: "0.20", discount: "0.20", lines: [{ description: "Synthetic service", qty: 3, unitPrice: "0.20", cost: "0.10" }] };
test("service voucher uses exact quantity rates and independent supplier costs", () => {
  const input = serviceVoucherInput(valid);
  assert.equal(input.net.toFixed(2), "0.60");
  assert.equal(input.cost.toFixed(2), "0.30");
  assert.equal(input.lines[0].cost.div(input.lines[0].qty).toFixed(2), "0.10");
});
test("service voucher rejects missing billing/supplier accounts, invalid dates and quantities", () => {
  for (const body of [{ ...valid, supplierId: undefined }, { ...valid, customerId: undefined }, { ...valid, date: "2035-02-30" }, { ...valid, lines: [] }, { ...valid, lines: [{ ...valid.lines[0], qty: 1.5 }] }, { ...valid, lines: [{ description: "Missing buying", unitPrice: "1" }] }, { ...valid, discount: "99" }, { ...valid, paid: "0.60" }]) assert.throws(() => serviceVoucherInput(body));
});

test("visa invoices require one identified passenger per line and preserve exact final rates", () => {
  const line = { description: "Visa processing", qty: 1, unitPrice: "0.31", cost: "0.12", visaDetails: { fullName: " Passenger One ", passportNo: "TEST123", country: "Saudi Arabia", travelDate: "2035-01-05", exitDate: "2035-01-20" } };
  const body = { date: valid.date, customerId: valid.customerId, supplierId: valid.supplierId, lines: [line, { ...line, visaDetails: { ...line.visaDetails, fullName: "Passenger Two", passportNo: "TEST456" } }] };
  const input = serviceVoucherInput(body, "VISA");
  assert.equal(input.net.toFixed(2), "0.62"); assert.equal(input.cost.toFixed(2), "0.24");
  assert.equal(input.visaDetails?.[0].fullName, "Passenger One");
  assert.throws(() => serviceVoucherInput(body));
  for (const changed of [{ ...line, qty: 2 }, { ...line, serviceId: "service" }, { ...line, visaDetails: { ...line.visaDetails, passportNo: "" } }, { ...line, visaDetails: { ...line.visaDetails, status: "APPROVED" } }, { ...line, visaDetails: { ...line.visaDetails, exitDate: "2035-01-01" } }, { ...line, visaDetails: { ...line.visaDetails, travelDate: "2035-02-30" } }]) assert.throws(() => serviceVoucherInput({ ...body, lines: [changed] }, "VISA"));
  assert.throws(() => serviceVoucherInput({ ...body, tax: "1" }, "VISA"));
  assert.throws(() => serviceVoucherInput({ ...body, lines: Array(51).fill(line) }, "VISA"));
});
