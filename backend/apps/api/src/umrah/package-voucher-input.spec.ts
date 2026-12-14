import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { packageVoucherInput } from "./package-voucher-input";
import { storedPackageVoucher } from "./stored-package-voucher";

const component = { kind: "HOTEL", description: "Synthetic agreed whole-stay component", qty: 2, buying: "0.10", selling: "0.20", supplierId: "supplier" };
const body = { date: "2035-01-02", customerId: "customer", components: [component] };

test("a package visa may link exactly one passenger without changing legacy component inputs", () => {
  assert.equal(packageVoucherInput(body).components[0].passengerId, undefined);
  const linked = { ...component, kind: "VISA", qty: 1, passengerId: "person" };
  assert.equal(packageVoucherInput({ ...body, components: [linked] }).components[0].passengerId, "person");
  for (const rows of [[{ ...linked, qty: 2 }], [{ ...linked, kind: "HOTEL" }], [{ ...linked, passengerId: "bad/id" }], [linked, linked]]) assert.throws(() => packageVoucherInput({ ...body, components: rows }));
  const input = packageVoucherInput({ ...body, components: [linked] });
  assert.doesNotMatch(JSON.stringify(storedPackageVoucher({ version: 1, date: input.date, components: input.components })), /passengerId|person|supplier|cost|buying/);
});
test("package components retain independent exact rates and aggregate all service families", () => {
  const result = packageVoucherInput({ ...body, components: [component, { ...component, kind: "VISA", qty: 1 }, { ...component, kind: "TICKET", qty: 1 }, { ...component, kind: "TRANSPORT", qty: 1 }] });
  assert.equal(result.net.toFixed(2), "1.00"); assert.equal(result.cost.toFixed(2), "0.50");
  assert.equal(result.components[0].net, "0.40"); assert.equal(result.components[0].buying, "0.10");
  const big = packageVoucherInput({ ...body, components: [{ ...component, qty: 1, selling: "900719925474099.99" }] });
  assert.equal(big.net.toFixed(2), "900719925474099.99");
});
test("package input rejects unapproved finance semantics, partial data and invalid quantities", () => {
  for (const value of [null, { ...body, date: "2035-02-30" }, { ...body, paid: "1" }, { ...body, exchangeRate: "2" }, { ...body, components: [] },
    ...[{ ...component, kind: "OTHER" }, { ...component, supplierId: undefined }, { ...component, qty: 0 }, { ...component, qty: 0.5 }, { ...component, buying: "0.001" }, { ...component, selling: undefined }, { ...component, tax: "1" }, { ...component, flights: [] }].map(row => ({ ...body, components: [row] }))]) assert.throws(() => packageVoucherInput(value));
  assert.equal(packageVoucherInput({ ...body, components: [{ ...component, buying: "0", supplierId: undefined }] }).cost.toFixed(2), "0.00");
});

test("stored package projection validates exact component totals and excludes buying and supplier identifiers", () => {
  const input = packageVoucherInput(body);
  const snapshot = { version: 1, date: input.date, components: input.components };
  const value = storedPackageVoucher(snapshot)!;
  assert.equal(value.date, "2035-01-02"); assert.equal(value.net.toFixed(2), "0.40");
  assert.deepEqual(value.components, [{ kind: "HOTEL", description: component.description, qty: 2, selling: "0.20", net: "0.40", flights: [] }]);
  assert.doesNotMatch(JSON.stringify(value), /buying|supplier|cost/);
  assert.equal(storedPackageVoucher(null), null); assert.equal(storedPackageVoucher(undefined), null);
  for (const raw of [[], {}, { ...snapshot, version: 2 }, { ...snapshot, components: [{ ...input.components[0], cost: "9.00" }] }, { ...snapshot, components: [{ ...input.components[0], net: "0.41" }] }, { ...snapshot, components: [{ ...input.components[0], qty: undefined }] }]) assert.throws(() => storedPackageVoucher(raw));
});
