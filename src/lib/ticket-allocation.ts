export type AllocationFlight = { flightNumber: string; from: string; to: string; departureAt: string; arrivalAt: string };
export type TicketAllocation = { id: string; bookingNumber: string; customerId: string; branchId: string; customerName: string; groupNumber: string; available: number; supplierId?: string; airlineId?: string; flights: AllocationFlight[] };

export function parseTicketAllocation(raw: unknown, id: string): TicketAllocation {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Seat allocation response is unavailable.");
  const row = raw as Record<string, unknown>;
  const ref = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);
  const count = row._count as { tickets?: unknown } | undefined;
  const customer = row.customer as { fullName?: unknown } | undefined, group = row.group as { groupNumber?: unknown; supplierId?: unknown; airlineId?: unknown } | undefined;
  if (row.id !== id || !ref(row.id) || !ref(row.customerId) || !ref(row.branchId) || typeof row.bookingNumber !== "string" || row.status !== "BOOKED" || typeof row.seats !== "number" || !Number.isSafeInteger(row.seats) || row.seats < 1 || row.seats > 1000 || typeof count?.tickets !== "number" || !Number.isSafeInteger(count.tickets) || count.tickets < 0 || count.tickets >= row.seats || typeof customer?.fullName !== "string" || typeof group?.groupNumber !== "string") throw new Error("Use a confirmed allocation with unissued seats in your permitted branches.");
  for (const value of [group.supplierId, group.airlineId]) if (value !== null && value !== undefined && !ref(value)) throw new Error("Saved allocation references need review.");
  let flights: AllocationFlight[] = [];
  if (row.flightItinerary !== null && row.flightItinerary !== undefined) {
    const value = row.flightItinerary as { version?: unknown; flights?: unknown };
    if (value.version !== 1 || !Array.isArray(value.flights) || value.flights.length < 1 || value.flights.length > 20) throw new Error("Saved allocation flights need review.");
    flights = value.flights.map(raw => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Saved allocation flights need review.");
      const value = raw as Record<string, unknown>;
      for (const key of ["flightNumber", "from", "to", "departureAt", "arrivalAt"]) if (typeof value[key] !== "string" || !value[key]) throw new Error("Saved allocation flights need review.");
      for (const key of ["departureAt", "arrivalAt"]) if (!/^\d{4}-\d{2}-\d{2}T/.test(value[key] as string) || !Number.isFinite(Date.parse(value[key] as string)) || new Date(value[key] as string).toISOString() !== value[key]) throw new Error("Saved allocation flight times need review.");
      return { flightNumber: value.flightNumber as string, from: value.from as string, to: value.to as string, departureAt: value.departureAt as string, arrivalAt: value.arrivalAt as string };
    });
  }
  return { id: row.id, bookingNumber: row.bookingNumber, customerId: row.customerId, branchId: row.branchId, customerName: customer.fullName, groupNumber: group.groupNumber, available: row.seats - count.tickets, ...(typeof group.supplierId === "string" ? { supplierId: group.supplierId } : {}), ...(typeof group.airlineId === "string" ? { airlineId: group.airlineId } : {}), flights };
}
