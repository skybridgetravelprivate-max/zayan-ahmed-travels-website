import { BadRequestException } from "@nestjs/common";
import type { PrismaService } from "../common/prisma.service";

/** Explicit UTC windows; no assumed travel horizon or financial estimates. */
export async function upcomingServices(db: PrismaService, key: "upcoming-flights" | "nearby-transport", q: Record<string, string>) {
  if (!q.from || !q.to) throw new BadRequestException("Select both start and end dates for scheduled services");
  const from = new Date(q.from + "T00:00:00.000Z"), to = new Date(q.to + "T00:00:00.000Z");
  to.setUTCDate(to.getUTCDate() + 1);
  const range = { gte: from, lt: to };
  if (key === "upcoming-flights") {
    const rows = await db.ticketSale.findMany({ where: { status: "ISSUED", departureAt: range },
      select: { ticketNumber: true, sector: true, flightNumber: true, departureAt: true, arrivalAt: true, customer: { select: { fullName: true } }, airline: { select: { name: true } }, pnr: { select: { pnr: true } } },
      orderBy: [{ departureAt: "asc" }, { id: "asc" }], take: 50001 });
    if (rows.length > 50000) throw new BadRequestException("More than 50000 scheduled records; narrow the dates");
    return rows.map(row => ({ ticket: row.ticketNumber, customer: row.customer?.fullName ?? "", airline: row.airline?.name ?? "", pnr: row.pnr?.pnr ?? "", sector: row.sector, flight: row.flightNumber,
      departureUTC: row.departureAt?.toISOString() ?? "", arrivalUTC: row.arrivalAt?.toISOString() ?? "" }));
  }
  const rows = await db.transportBooking.findMany({ where: { tripDate: range, NOT: { status: { equals: "cancelled", mode: "insensitive" } } },
    select: { bookingNumber: true, tripDate: true, tripTime: true, pickup: true, dropoff: true, route: true, paxCount: true, status: true, customer: { select: { fullName: true } }, vehicle: { select: { plateNumber: true } } },
    orderBy: [{ tripDate: "asc" }, { id: "asc" }], take: 50001 });
  if (rows.length > 50000) throw new BadRequestException("More than 50000 scheduled records; narrow the dates");
  return rows.map(row => ({ booking: row.bookingNumber, customer: row.customer?.fullName ?? "", tripDateUTC: row.tripDate.toISOString(), scheduledTime: row.tripTime ?? "", pickup: row.pickup, dropoff: row.dropoff, route: row.route, passengers: row.paxCount, vehicle: row.vehicle?.plateNumber ?? "", status: row.status }));
}
