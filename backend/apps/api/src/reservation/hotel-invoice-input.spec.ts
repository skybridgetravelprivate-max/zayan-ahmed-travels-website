import assert from "node:assert/strict";
import test from "node:test";
import { hotelInvoiceInput } from "./hotel-invoice-input";

const row = { hotelId: "hotel", supplierId: "supplier", checkIn: "2044-02-28", nights: 2, rooms: 3, occupancy: 2, buyingPerNight: "0.10", sellingPerNight: "0.30" };
const input = { date: "2044-02-27", customerId: "customer", stays: [row] };

test("quoted hotel rows convert aggregate native nightly rates and distribute exact room cents", () => {
  const foreignNightlyPricing = { buying: { currency: "SAR", amount: "0.01", roe: "1.5" }, selling: { currency: "USD", amount: "0.02", roe: "1.5" } };
  const quoted = { ...row, nights: 3, rooms: 2, buyingPerNight: undefined, sellingPerNight: undefined, foreignNightlyPricing };
  const result = hotelInvoiceInput({ ...input, stays: [quoted, row] });
  assert.equal(result.stays[0].nightlyPricing!.quotation.buying.baseAmount, "0.09");
  assert.deepEqual(result.reservation.segments[0].rooms.map(room => room.supplierCost), ["0.05", "0.04"]);
  assert.deepEqual(result.reservation.segments[0].rooms.map(room => room.sellingPrice), ["0.09", "0.09"]);
  assert.throws(() => hotelInvoiceInput({ ...input, stays: [{ ...quoted, buyingPerNight: "0.01" }] }));
  assert.throws(() => hotelInvoiceInput({ ...input, stays: [{ ...quoted, foreignNightlyPricing: { ...foreignNightlyPricing, buying: { ...foreignNightlyPricing.buying, roe: "0" } } }] }));
  assert.equal("nightlyPricing" in hotelInvoiceInput(input).stays[0], false);
});

test("hotel invoice guest lists map to exact rooms without changing empty legacy inputs", () => {
  assert.deepEqual(hotelInvoiceInput({ ...input, stays: [{ ...row, roomPassengers: [[], [], []] }] }), hotelInvoiceInput(input));
  const parsed = hotelInvoiceInput({ ...input, stays: [{ ...row, roomPassengers: [["person-b", "person-a"], [], ["person-c"]] }] });
  assert.deepEqual(parsed.reservation.segments[0].rooms.map(room => room.passengerIds || []), [["person-a", "person-b"], [], ["person-c"]]);
  assert.equal(parsed.reservation.segments[0].rooms[0].sellingPrice, "0.60");
  for (const roomPassengers of [null, [], [[], []], [["person", "person"], [], []], [["person"], ["person"], []], [["a", "b", "c"], [], []], [["bad/id"], [], []]]) assert.throws(() => hotelInvoiceInput({ ...input, stays: [{ ...row, roomPassengers }] }));
});
test("hotel nightly rates convert exactly to whole-stay room amounts across leap day", () => {
  const result = hotelInvoiceInput(input);
  assert.equal(result.stays[0].checkOut, "2044-03-01");
  assert.equal(result.reservation.segments[0].rooms.length, 3);
  assert.equal(result.reservation.segments[0].rooms[0].supplierCost, "0.20");
  const unknown = hotelInvoiceInput({ ...input, stays: [{ ...row, mealPlan: null, adultsPerRoom: null, childrenPerRoom: null, cancellationDeadline: null }] });
  assert.equal(unknown.stays[0].adultsPerRoom, undefined);
  assert.equal(result.reservation.segments[0].rooms[0].sellingPrice, "0.60");
});
test("hotel invoice rejects unapproved currency, excess precision, invalid dates and quantities", () => {
  for (const patch of [{ currency: "SAR" }, { buyingPerNight: "0.001" }, { nights: 0 }, { nights: 1.5 }, { rooms: 21 }, { occupancy: 0 }, { checkIn: "2043-02-29" }, { supplierId: undefined }, { sellingPerNight: "999999999999.99" }]) assert.throws(() => hotelInvoiceInput({ ...input, stays: [{ ...row, ...patch }] }));
  assert.throws(() => hotelInvoiceInput({ ...input, paid: "1.00" }));
  assert.throws(() => hotelInvoiceInput({ ...input, stays: Array.from({ length: 6 }, () => ({ ...row, rooms: 20 })) }));
});

test("hotel stay details preserve optional guest composition and UTC deadline without changing prices", () => {
  const result = hotelInvoiceInput({ ...input, stays: [{ ...row, occupancy: 3, mealPlan: " Breakfast ", roomView: "City", adultsPerRoom: 2, childrenPerRoom: 1, cancellationDeadline: "2044-02-27T14:30:00.000Z" }] });
  assert.equal(result.stays[0].mealPlan, "Breakfast");
  assert.equal(result.reservation.segments[0].childrenPerRoom, 1);
  assert.equal(result.reservation.segments[0].cancellationDeadline, "2044-02-27T14:30:00.000Z");
  assert.equal(result.reservation.segments[0].rooms[0].supplierCost, "0.20");
  for (const patch of [{ adultsPerRoom: 1 }, { childrenPerRoom: 0 }, { adultsPerRoom: 2, childrenPerRoom: 1 }, { adultsPerRoom: 0, childrenPerRoom: 0 }, { adultsPerRoom: 1.5, childrenPerRoom: 0 }, { cancellationDeadline: "2044-02-30T14:30:00.000Z" }, { cancellationDeadline: "2044-02-27T14:30" }, { mealPlan: "x\n" }]) assert.throws(() => hotelInvoiceInput({ ...input, stays: [{ ...row, ...patch }] }));
});
