import assert from "node:assert/strict";
import test from "node:test";
import { hotelGuestPrefix, hotelRoomGuestPayload } from "./hotel-guests";

test("guest payload isolates hotel rows and rooms and preserves empty legacy inputs", () => {
  const form = new FormData();
  assert.equal(hotelRoomGuestPayload(form, 0, 2, 2), undefined);
  form.set(hotelGuestPrefix(0,0) + "0", "person-b"); form.set(hotelGuestPrefix(0,0) + "1", "person-a");
  form.set(hotelGuestPrefix(0,1) + "2", "person-c"); form.set(hotelGuestPrefix(1,0) + "3", "another-hotel");
  assert.deepEqual(hotelRoomGuestPayload(form, 0, 2, 2), [["person-a", "person-b"], ["person-c"]]);
  assert.throws(() => hotelRoomGuestPayload(form, 0, 2, 1));
  form.set(hotelGuestPrefix(0,1) + "2", "person-a"); assert.throws(() => hotelRoomGuestPayload(form, 0, 2, 2));
  form.set(hotelGuestPrefix(0,1) + "2", "bad/id"); assert.throws(() => hotelRoomGuestPayload(form, 0, 2, 2));
  assert.throws(() => hotelRoomGuestPayload(form, 0, 21, 2));
});
