import { storedFlightLegs } from "./flight-legs";
import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { ticketVoucherInput, ticketVoucherId } from "./ticket-vouchers";
import { groupItineraryInput, groupFlightSnapshot } from "./ticket-group-itinerary";

test("group itinerary validates revisions, explicit clearing and chronological flight snapshots", () => {
  const flights = [{ flightNumber: "SYN42", from: "ISB", to: "JED", departureAt: "2035-01-02T05:00:00.123Z", arrivalAt: "2035-01-02T09:00Z" }];
  const input = groupItineraryInput({ revision: 0, reviewed: true, flights });
  assert.equal(input.flights[0].departureAt, flights[0].departureAt);
  assert.equal(input.flights[0].arrivalAt, "2035-01-02T09:00:00.000Z");
  assert.deepEqual(groupItineraryInput({ revision: 1, reviewed: true, flights: [] }).flights, []);
  assert.deepEqual(groupFlightSnapshot(null), []);
  for (const raw of [{ revision: -1, reviewed: true, flights }, { revision: 0.5, reviewed: true, flights }, { revision: 0, flights }, { revision: 0, reviewed: true }, { revision: 0, reviewed: true, flights, reservedSeats: 10 }, { revision: 0, reviewed: true, flights: [{ ...flights[0], arrivalAt: "2035-01-01T05:00Z" }] }, { revision: 0, reviewed: true, flights: Array(21).fill(flights[0]) }]) assert.throws(() => groupItineraryInput(raw));
  for (const raw of [{ version: 2, flights }, { version: 1 }, { version: 1, flights: [] }, { version: 1, flights, costs: "private" }]) assert.throws(() => groupFlightSnapshot(raw));
});

const row = { ticketNumber: " TKT-1 ", customerId: "customer", supplierId: "supplier", fare: "0.10", tax: "0.20", cost: "0.10" };
const valid = { date: "2035-01-02", tickets: [row] };

test("reviewed ticket charges reconcile native quotation amounts and replace duplicate scalar adjustments", () => {
  const detailed = { baseFare: "100", otherTaxes: "20", sellingBase: "150", extraTaxes: [{ code: "CC", amount: "2" }], fareCharge: { basis: "BASIC", amount: "10" }, buyingPsf: "3", partyCommission: "5", airlineCommission: "4", psf: "6", partyWithholding: "1", airlineWithholding: "2" };
  const quote = { buying: { currency: "PKR", amount: "123", roe: "1" }, selling: { currency: "PKR", amount: "162", roe: "1" } };
  const charged = { ticketNumber: "TKT-CHARGED", customerId: "customer", supplierId: "supplier", cost: "123", net: "162", foreignPricing: quote, ticketPricing: detailed };
  const normalized = ticketVoucherInput({ ...valid, tickets: [charged] }).tickets[0];
  assert.equal(normalized.ticketPricing?.buying, "123.00"); assert.equal(normalized.ticketPricing?.selling, "162.00");
  assert.equal(normalized.body.ticketPricing, undefined); assert.equal(ticketVoucherInput(valid).tickets[0].ticketPricing, undefined);
  for (const change of [{ foreignPricing: undefined }, { fare: "1" }, { tax: "1" }, { discount: "1" }, { commission: "1" }, { ticketPricing: { ...detailed, partyWithholding: "2" } }]) assert.throws(() => ticketVoucherInput({ ...valid, tickets: [{ ...charged, ...change }] }));
});

test("ticket quotations convert independently and reject unreconciled final amounts before posting", () => {
  const quotation = { buying: { currency: "SAR", amount: "100.25", roe: "75.1234" }, selling: { currency: "USD", amount: "200.10", roe: "76.1" } };
  const ticket = { ...row, cost: "7531.12", net: "15227.61", foreignPricing: quotation };
  const result = ticketVoucherInput({ ...valid, tickets: [ticket] }).tickets[0];
  assert.equal(result.foreignPricing?.buying.baseAmount, "7531.12");
  assert.equal(result.body.currency, "PKR");
  assert.equal(result.body.foreignPricing, undefined);
  assert.equal(ticketVoucherInput(valid).tickets[0].foreignPricing, undefined);
  for (const bad of [{ ...ticket, cost: "7531.11" }, { ...ticket, net: "15227.62" }, { ...ticket, net: undefined }, { ...ticket, currency: "SAR" }, { ...ticket, exchangeRate: "2" }, { ...ticket, foreignPricing: null }, { ...ticket, foreignPricing: { ...quotation, selling: { ...quotation.selling, baseAmount: "1" } } }]) assert.throws(() => ticketVoucherInput({ ...valid, tickets: [bad] }));
});
test("ticket vouchers persist observed GDS and sector details separately from scalar issuance fields", () => {
  const input = ticketVoucherInput({ ...valid, tickets: [{ ...row, gds: "SABRE", sectorType: "INTERNATIONAL" }] });
  assert.deepEqual(input.tickets[0].travelDetails, { gds: "SABRE", sectorType: "INTERNATIONAL" });
  assert.equal(input.tickets[0].body.gds, undefined);
  assert.equal(ticketVoucherInput(valid).tickets[0].travelDetails, undefined);
  assert.deepEqual(storedFlightLegs({ version: 2, gds: "WEB", flights: [] }), []);
  for (const details of [{ gds: "FORGED" }, { gds: null }, { sectorType: "other" }]) assert.throws(() => ticketVoucherInput({ ...valid, tickets: [{ ...row, ...details }] }));
  for (const snapshot of [{ version: 2, gds: "FORGED", flights: [] }, { version: 2, flights: [] }, { version: 2, gds: "WEB", flights: [], cost: "1" }]) assert.throws(() => storedFlightLegs(snapshot));
});
test("ticket voucher preserves exact monetary inputs, distinct tickets and bounded actor-scoped identity", () => {
  const input = ticketVoucherInput(valid);
  assert.equal(input.tickets[0].body.ticketNumber, "TKT-1");
  assert.equal(input.tickets[0].body.fare, "0.10");
  assert.equal(input.tickets[0].body.tax, "0.20");
  assert.equal(input.tickets[0].body.paidAmount, 0);
  assert.equal(ticketVoucherInput({ ...valid, seatBookingId: "tsb_valid" }).seatBookingId, "tsb_valid");
  assert.equal(ticketVoucherInput(valid).seatBookingId, undefined);
  for (const seatBookingId of [null, "", "bad/id", [], "x".repeat(101)]) assert.throws(() => ticketVoucherInput({ ...valid, seatBookingId }));
  const id = ticketVoucherId("actor", "synthetic-key");
  assert.ok(id.length + 3 <= 80);
  assert.notEqual(id, ticketVoucherId("other", "synthetic-key"));
});
test("ticket voucher refuses partial payments, duplicate numbers, foreign row branches and unspecified inventory rules", () => {
  for (const value of [null, { ...valid, date: "2035-02-30" }, { ...valid, tickets: [] }, { ...valid, tickets: [row, { ...row }] }, { ...valid, tickets: [{ ...row, paidAmount: "1" }] }, { ...valid, tickets: [{ ...row, paymentMethod: "CASH" }] }, { ...valid, tickets: [{ ...row, branchId: "foreign" }] }, { ...valid, tickets: [{ ...row, groupId: "group" }] }, { ...valid, tickets: [{ ...row, supplierId: undefined }] }, { ...valid, tickets: [{ ...row, fare: "1.001" }] }, { ...valid, tickets: [{ ...row, customerId: undefined }] }]) assert.throws(() => ticketVoucherInput(value));
});


test("ticket flight rows derive consistent UTC summaries and reject invalid times while allowing open-jaw itineraries", () => {
  const flights = [
    { flightNumber: "QR1", from: "ISB", to: "DOH", departureAt: "2035-01-02T09:00:00+05:00", arrivalAt: "2035-01-02T07:00:00Z" },
    { flightNumber: "QR2", from: "DOH", to: "KUL", departureAt: "2035-01-02T08:00:00Z", arrivalAt: "2035-01-02T12:00:00Z" },
  ];
  const result = ticketVoucherInput({ ...valid, tickets: [{ ...row, flights }] });
  assert.equal(result.tickets[0].body.sector, "ISB-DOH-KUL");
  assert.equal(result.tickets[0].body.departureAt, "2035-01-02T04:00:00.000Z");
  assert.equal(result.tickets[0].flights.length, 2);
  const openJaw = ticketVoucherInput({ ...valid, tickets: [{ ...row, flights: [flights[0], { ...flights[1], from: "JED" }] }] });
  assert.equal(openJaw.tickets[0].body.sector, "ISB-DOH / JED-KUL");
  for (const bad of [{ ...row, flights, arrivalAt: "2035-01-02T13:00:00Z" }, { ...row, flights: [{ ...flights[0], departureAt: "2035-01-02T09:00" }] }, { ...row, flights: [flights[0], { ...flights[1], departureAt: "2035-01-02T06:00:00Z" }] }]) assert.throws(() => ticketVoucherInput({ ...valid, tickets: [bad] }));
});


test("versioned stored itinerary fails closed while legacy summaries remain readable", () => {
  assert.deepEqual(storedFlightLegs(null), []);
  assert.deepEqual(storedFlightLegs("legacy route"), []);
  assert.throws(() => storedFlightLegs({ version: 1 }));
  assert.throws(() => storedFlightLegs({ version: 1, flights: [] }));
});
