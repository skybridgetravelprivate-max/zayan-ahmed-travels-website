import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";

/** Issuance and return both lock the group before individual ticket rows. */
export async function lockTicketRefundGroup(tx: Prisma.TransactionClient, id: string) {
  const ticket = await tx.ticketSale.findUnique({ where: { id }, select: { seatBookingId: true, groupId: true, customerId: true } });
  if (!ticket?.seatBookingId) return null;
  const seat = await tx.ticketSeatBooking.findUnique({ where: { id: ticket.seatBookingId }, select: { groupId: true } });
  if (!seat || seat.groupId !== ticket.groupId) throw new ConflictException("Ticket allocation needs reconciliation");
  if (ticket.customerId) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"customer:" + ticket.customerId},1))::text`;
    await tx.$queryRaw`SELECT id FROM "Customer" WHERE id=${ticket.customerId} FOR SHARE`;
  }
  await tx.$queryRaw`SELECT id FROM "TicketGroup" WHERE id=${seat.groupId} FOR UPDATE`;
  return { seatBookingId: ticket.seatBookingId, groupId: seat.groupId, customerId: ticket.customerId };
}

export async function assertTicketRefundGroup(
  tx: Prisma.TransactionClient,
  ticket: { seatBookingId: string | null; groupId: string | null; customerId: string | null; branchId: string | null },
  locked: Awaited<ReturnType<typeof lockTicketRefundGroup>>,
) {
  if (!ticket.seatBookingId && !locked) return;
  const fail = (): never => { throw new ConflictException("Ticket allocation needs reconciliation before refund"); };
  if (!locked || locked.seatBookingId !== ticket.seatBookingId || locked.groupId !== ticket.groupId || locked.customerId !== ticket.customerId) return fail();
  const seat = await tx.ticketSeatBooking.findUnique({ where: { id: locked.seatBookingId } });
  const group = await tx.ticketGroup.findUnique({ where: { id: locked.groupId } });
  if (!seat || !group || seat.groupId !== group.id || seat.status !== "BOOKED" || seat.customerId !== ticket.customerId || seat.branchId !== ticket.branchId) return fail();
  const proof = await tx.auditLog.findUnique({ where: { id: seat.id } });
  if (!proof?.after || typeof proof.after !== "object" || Array.isArray(proof.after) || proof.after.fingerprint !== seat.fingerprint) return fail();
  const tracked = await tx.ticketSeatBooking.aggregate({ where: { groupId: group.id, status: { in: ["HELD", "BOOKED"] } }, _sum: { seats: true } });
  const used = await tx.ticketSale.count({ where: { seatBookingId: seat.id, status: { not: "REISSUED" } } });
  if (!Number.isSafeInteger(seat.seats) || seat.seats < 1 || seat.seats > 1000 || used > seat.seats || group.reservedSeats < seat.seats || group.reservedSeats < (tracked._sum.seats || 0) || group.reservedSeats > group.totalSeats) return fail();
  // A financial refund deliberately retains the local reservation. Returning it
  // requires a separate, reviewed operation after every issued ticket is refunded.
}
