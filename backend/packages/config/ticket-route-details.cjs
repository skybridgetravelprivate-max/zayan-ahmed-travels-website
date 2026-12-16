"use strict";
const ticketGds = Object.freeze(["SABRE", "TRAVELPORT", "AMADEUS", "WEB", "GROUP TICKET", "AKBAR TRAVEL"]);
const ticketSectorTypes = Object.freeze(["INTERNATIONAL", "DOMESTIC"]);
function ticketRouteDetails(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !["gds", "sectorType"].includes(key))) throw new Error("Invalid ticket route details");
  if (raw.gds !== undefined && !ticketGds.includes(raw.gds)) throw new Error("Select a supported ticket GDS");
  if (raw.sectorType !== undefined && !ticketSectorTypes.includes(raw.sectorType)) throw new Error("Select international or domestic sector type");
  return raw.gds === undefined && raw.sectorType === undefined ? undefined : { ...(raw.gds !== undefined ? { gds: raw.gds } : {}), ...(raw.sectorType !== undefined ? { sectorType: raw.sectorType } : {}) };
}
module.exports = { ticketGds, ticketSectorTypes, ticketRouteDetails };
