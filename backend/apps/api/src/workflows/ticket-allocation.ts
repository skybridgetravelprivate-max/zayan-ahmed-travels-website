import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { AuthUser } from "../auth/auth.types";
import { assertPeopleLinks, assertPeopleLinksInBranch, branchWhere } from "../auth/record-scope";
import { groupFlightSnapshot } from "./ticket-group-itinerary";
import type { FlightLeg } from "./flight-legs";

/** Serializes issuance with hold/confirm/release on the existing group lock. */
export async function lockTicketAllocation(tx: Prisma.TransactionClient, user: AuthUser, id: string, branchId: string, tickets: { body: Record<string, unknown>; flights: FlightLeg[] }[]) {
  const initial = await tx.ticketSeatBooking.findFirst({ where: { id, ...branchWhere(user) }, select: { groupId: true } });
  if (!initial) throw new NotFoundException("Seat allocation unavailable");
  await tx.$queryRaw`SELECT id FROM "TicketGroup" WHERE id=${initial.groupId} FOR UPDATE`;
  const booking = await tx.ticketSeatBooking.findFirst({ where: { id, ...branchWhere(user) } });
  const group = await tx.ticketGroup.findUnique({ where: { id: initial.groupId } });
  if (!booking || !group || booking.groupId !== initial.groupId || booking.branchId !== branchId) throw new NotFoundException("Seat allocation unavailable in this voucher branch");
  await assertPeopleLinks(tx, user, booking); await assertPeopleLinksInBranch(tx, booking, branchId);
  if (booking.status !== "BOOKED" || group.status !== "OPEN") throw new ConflictException("Use a confirmed allocation in an open group");
  const proof = await tx.auditLog.findUnique({ where: { id: booking.id } });
  if (!proof?.after || typeof proof.after !== "object" || Array.isArray(proof.after) || proof.after.fingerprint !== booking.fingerprint) throw new ConflictException("Seat allocation audit evidence needs review");
  const tracked = await tx.ticketSeatBooking.aggregate({ where: { groupId: group.id, status: { in: ["HELD", "BOOKED"] } }, _sum: { seats: true } });
  if (!Number.isSafeInteger(booking.seats) || booking.seats < 1 || booking.seats > 1000 || group.reservedSeats < (tracked._sum.seats || 0) || group.reservedSeats > group.totalSeats || group.reservedSeats < booking.seats) throw new ConflictException("Group inventory needs reconciliation");
  const issuedCount = await tx.ticketSale.count({ where: { seatBookingId: id, status: { not: "REISSUED" } } });
  if (issuedCount + tickets.length > booking.seats) throw new ConflictException("Not enough unissued seats in this allocation");
  const candidates = tickets.map(ticket => ticket.body.passengerId).filter((id): id is string => typeof id === "string");
  const issued = await tx.ticketSale.findMany({ where: { groupId: group.id, passengerId: { in: candidates }, status: { not: "REISSUED" } }, select: { passengerId: true } });
  const passengers = new Set(issued.map(row => row.passengerId));
  const flights = groupFlightSnapshot(booking.flightItinerary);
  for (const ticket of tickets) {
    const row = ticket.body;
    if (row.customerId !== booking.customerId || typeof row.passengerId !== "string" || passengers.has(row.passengerId)) throw new BadRequestException("Each allocated seat requires a distinct passenger and the allocation's billing customer");
    passengers.add(row.passengerId);
    if ((group.supplierId && row.supplierId !== group.supplierId) || (group.airlineId && row.airlineId !== group.airlineId)) throw new BadRequestException("Ticket supplier and airline must match the allocated group");
    if (flights.length && JSON.stringify(ticket.flights) !== JSON.stringify(flights)) throw new BadRequestException("Ticket flights must match the saved allocation itinerary");
  }
  // Existing reserved seats are consumed by issuance, never incremented a second time.
  return { groupId: group.id, seatBookingId: booking.id };
}
