import { BadRequestException } from "@nestjs/common";

export function serviceReportFilters(query: Record<string, string>) {
  const reference = (field: string) => {
    const value = query[field];
    if (value === undefined || value === "" || value === "all") return undefined;
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new BadRequestException("Select a valid report account or hotel");
    return value;
  };
  if (query.status !== undefined && typeof query.status !== "string") throw new BadRequestException("Use a valid service status");
  const status = query.status?.trim();
  if (status && (status.length > 40 || !/^[A-Za-z0-9 _-]+$/.test(status))) throw new BadRequestException("Use a valid service status");
  return { hotelId: reference("hotelId"), customerId: reference("customerId"), status: status && status.toUpperCase() !== "ALL" ? status.toUpperCase() : undefined };
}

export function matchesServiceFilters(row: { hotelId?: string | null; customerId?: string | null; status?: string | null }, filters: ReturnType<typeof serviceReportFilters>) {
  return (!filters.hotelId || row.hotelId === filters.hotelId) && (!filters.customerId || row.customerId === filters.customerId) && (!filters.status || row.status?.trim().toUpperCase() === filters.status);
}
