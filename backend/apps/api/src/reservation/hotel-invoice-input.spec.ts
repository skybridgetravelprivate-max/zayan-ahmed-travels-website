import assert from "node:assert/strict";
import test from "node:test";
import { hotelInvoiceInput } from "./hotel-invoice-input";

const row = { hotelId: "hotel", supplierId: "supplier", checkIn: "2044-02-28", nights: 2, rooms: 3, occupancy: 2, buyingPerNight: "0.10", sellingPerNight: "0.30" };
const input = { date: "2044-02-27", customerId: "customer", stays: [row] };
test("hotel nightly rates convert exactly to whole-stay room amounts across leap day", () => {
  const result = hotelInvoiceInput(input);
  assert.equal(result.stays[0].checkOut, "2044-03-01");
  assert.equal(result.reservation.segments[0].rooms.length, 3);
  assert.equal(result.reservation.segments[0].rooms[0].supplierCost, "0.20");
  assert.equal(result.reservation.segments[0].rooms[0].sellingPrice, "0.60");
});
test("hotel invoice rejects unapproved currency, excess precision, invalid dates and quantities", () => {
  for (const patch of [{ currency: "SAR" }, { buyingPerNight: "0.001" }, { nights: 0 }, { nights: 1.5 }, { rooms: 21 }, { occupancy: 0 }, { checkIn: "2043-02-29" }, { supplierId: undefined }, { sellingPerNight: "999999999999.99" }]) assert.throws(() => hotelInvoiceInput({ ...input, stays: [{ ...row, ...patch }] }));
  assert.throws(() => hotelInvoiceInput({ ...input, paid: "1.00" }));
  assert.throws(() => hotelInvoiceInput({ ...input, stays: Array.from({ length: 6 }, () => ({ ...row, rooms: 20 })) }));
});
