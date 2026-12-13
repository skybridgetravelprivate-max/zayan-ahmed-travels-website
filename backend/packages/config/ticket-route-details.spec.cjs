const test = require("node:test");
const assert = require("node:assert/strict");
const { ticketRouteDetails, ticketGds, ticketSectorTypes } = require("./ticket-route-details.cjs");
test("ticket route metadata accepts observed choices without guessing missing providers", () => {
  assert.equal(ticketRouteDetails({}), undefined);
  for (const gds of ticketGds) for (const sectorType of ticketSectorTypes) assert.deepEqual(ticketRouteDetails({ gds, sectorType }), { gds, sectorType });
  for (const raw of [null, [], { gds: null }, { gds: "sabre" }, { gds: "unknown" }, { sectorType: "other" }, { gds: "WEB", cost: "0" }]) assert.throws(() => ticketRouteDetails(raw));
});
