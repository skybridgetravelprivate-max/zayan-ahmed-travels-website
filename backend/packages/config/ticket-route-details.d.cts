export const ticketGds: readonly string[];
export const ticketSectorTypes: readonly string[];
export type TicketRouteDetails = { gds?: string; sectorType?: string };
export function ticketRouteDetails(raw: unknown): TicketRouteDetails | undefined;
