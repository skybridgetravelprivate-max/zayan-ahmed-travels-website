import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { transportInvoiceInput } from "./transport-invoices";
const trip = { customerId: "customer", supplierId: "supplier", pickup: "Airport", dropoff: "Hotel", tripDate: "2035-01-02", tripTime: "23:59", paxCount: 2, cost: "0.12", sellingPrice: "0.31" };
const valid = { date: "2035-01-01", trips: [trip] };
test("transport invoice normalizes independent final prices and UTC trips", () => {
  const parsed = transportInvoiceInput(valid);
  assert.equal(parsed.trips[0].tripDate, "2035-01-02T23:59:00.000Z");
  assert.equal(parsed.trips[0].cost, "0.12"); assert.equal(parsed.trips[0].sellingPrice, "0.31");
  assert.equal(transportInvoiceInput({ ...valid, trips: [{ ...trip, supplierId: undefined, cost: "0" }] }).trips[0].supplierId, undefined);
});
test("transport invoices reject invalid dates, partial receipts and ambiguous row quantities", () => {
  for (const body of [{ ...valid, paid: "0.31" }, { ...valid, date: "2035-02-30" }, { ...valid, trips: [] }, { ...valid, trips: Array(26).fill(trip) }, ...[{ ...trip, cost: undefined }, { ...trip, sellingPrice: null }, { ...trip, supplierId: undefined }, { ...trip, customerId: undefined }, { ...trip, paxCount: 1.5 }, { ...trip, tripTime: "24:00" }, { ...trip, tripDate: "2035-02-30" }, { ...trip, cost: "0.001" }, { ...trip, pickup: "" }, { ...trip, currency: "SAR" }].map(row => ({ ...valid, trips: [row] }))]) assert.throws(() => transportInvoiceInput(body));
});

test("transport flight rows normalize timezone and chronology without altering prices or legacy requests", () => {
  const flight = { flightNumber: "SYN42", from: "isb", to: "jed", departureAt: "2035-01-02T10:00+05:00", arrivalAt: "2035-01-02T09:00Z" };
  const parsed = transportInvoiceInput({ ...valid, trips: [{ ...trip, flights: [flight] }] });
  assert.deepEqual(parsed.trips[0].flightItinerary, { version: 1, flights: [{ ...flight, from: "ISB", to: "JED", departureAt: "2035-01-02T05:00:00.000Z", arrivalAt: "2035-01-02T09:00:00.000Z" }] });
  assert.equal(parsed.trips[0].cost, "0.12"); assert.equal(parsed.trips[0].sellingPrice, "0.31");
  assert.equal(Object.hasOwn(transportInvoiceInput(valid).trips[0], "flightItinerary"), false);
  for (const flights of [[], Array(21).fill(flight), [{ ...flight, departureAt: "2035-02-30T10:00Z" }], [{ ...flight, arrivalAt: "2035-01-02T04:00Z" }], [{ ...flight, flightNumber: "bad\nflight" }], [flight, { ...flight, departureAt: "2035-01-02T08:00Z" }]]) assert.throws(() => transportInvoiceInput({ ...valid, trips: [{ ...trip, flights }] }));
});
