import { BadRequestException } from "@nestjs/common";
import { ticketRouteDetails } from "../../../../packages/config/ticket-route-details.cjs";
export type FlightLeg = { flightNumber: string; from: string; to: string; departureAt: string; arrivalAt: string };
export function flightLegsInput(raw: unknown): FlightLeg[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) throw new BadRequestException("Use between 1 and 20 flight legs");
  const result = raw.map(value => {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !["flightNumber", "from", "to", "departureAt", "arrivalAt"].includes(k))) throw new BadRequestException("Invalid flight leg");
    const text = (key: string, max: number) => {
      const field = (value as Record<string, unknown>)[key];
      if (typeof field !== "string" || !field.trim() || field.length > max || /[\u0000-\u001f\u007f]/.test(field)) throw new BadRequestException("Complete each flight leg");
      return field.trim();
    };
    const instant = (key: string) => {
      const field = text(key, 40);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(field) || !Number.isFinite(Date.parse(field))) throw new BadRequestException("Flight times require an explicit timezone");
      const date = field.slice(0, 10);
      const clock = field.slice(11, 19).split(":");
      if (new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date || Number(clock[0]) > 23 || Number(clock[1]) > 59 || (clock[2] && Number(clock[2]) > 59)) throw new BadRequestException("Invalid flight calendar date/time");
      return new Date(field).toISOString();
    };
    const leg = { flightNumber: text("flightNumber", 40), from: text("from", 8).toUpperCase(), to: text("to", 8).toUpperCase(), departureAt: instant("departureAt"), arrivalAt: instant("arrivalAt") };
    if (!/^[A-Z0-9]{2,8}$/.test(leg.from) || !/^[A-Z0-9]{2,8}$/.test(leg.to) || leg.from === leg.to || leg.arrivalAt < leg.departureAt) throw new BadRequestException("Invalid flight route or chronology");
    return leg;
  });
  for (let i = 1; i < result.length; i++) if (result[i].departureAt < result[i - 1].arrivalAt) throw new BadRequestException("Flight legs must be in chronological order");
  return result;
}


/** Legacy unstructured itineraries retain their existing summary rendering. */
export function storedFlightLegs(value: unknown): FlightLeg[] {
  if (value && typeof value === "object" && !Array.isArray(value) && (value as { version?: unknown }).version === 2) {
    const details = value as Record<string, unknown>;
    if (Object.keys(details).some(key => !["version", "flights", "gds", "sectorType"].includes(key)) || !Array.isArray(details.flights)) throw new BadRequestException("Stored ticket route needs review");
    try { if (!ticketRouteDetails({ gds: details.gds, sectorType: details.sectorType })) throw new Error("Missing route details"); }
    catch { throw new BadRequestException("Stored ticket route needs review"); }
    return details.flights.length ? flightLegsInput(details.flights) : [];
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || (value as { version?: unknown }).version !== 1) return [];
  const flights = (value as { flights?: unknown }).flights;
  if (!Array.isArray(flights) || !flights.length) throw new BadRequestException("Stored itinerary needs review");
  return flightLegsInput(flights);
}
