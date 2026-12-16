import assert from "node:assert/strict";
import test from "node:test";
import { parseTicketAllocation } from "./ticket-allocation";

const flight = { flightNumber: "SYN1", from: "ISB", to: "JED", departureAt: "2035-01-02T10:00:00.123Z", arrivalAt: "2035-01-02T14:00:00.456Z" };
const fixture = { id: "allocation", bookingNumber: "SYN-ALLOCATION", customerId: "customer", branchId: "branch", status: "BOOKED", seats: 3, _count: { tickets: 1 }, customer: { fullName: "Synthetic customer" }, group: { groupNumber: "SYN-GROUP", supplierId: "supplier", airlineId: "airline" }, flightItinerary: { version: 1, flights: [flight] }, fingerprint: "private", costs: "private" };
test("allocation prefilling retains exact saved flights and scopes account defaults without private fields", () => {
  const result = parseTicketAllocation(fixture, "allocation");
  assert.equal(result.available, 2);
  assert.equal(result.customerId, "customer"); assert.equal(result.supplierId, "supplier");
  assert.deepEqual(result.flights, [flight]);
  assert.doesNotMatch(JSON.stringify(result), /private|fingerprint|costs/);
  assert.deepEqual(parseTicketAllocation({ ...fixture, flightItinerary: null }, "allocation").flights, []);
});
test("unavailable, released, full, inconsistent and malformed allocation responses do not open issuance", () => {
  for (const raw of [null, [], { ...fixture, id: "another" }, { ...fixture, status: "HELD" }, { ...fixture, status: "RELEASED" }, { ...fixture, branchId: "bad/id" }, { ...fixture, _count: {} }, { ...fixture, _count: { tickets: 3 } }, { ...fixture, _count: { tickets: -1 } }, { ...fixture, seats: 1.5 }, { ...fixture, flightItinerary: { version: 1, flights: [] } }, { ...fixture, flightItinerary: { version: 1, flights: [{ ...flight, departureAt: "2035-01-02T10:00:00" }] } }, { ...fixture, group: { ...fixture.group, supplierId: "bad/id" } }]) assert.throws(() => parseTicketAllocation(raw, "allocation"));
});
