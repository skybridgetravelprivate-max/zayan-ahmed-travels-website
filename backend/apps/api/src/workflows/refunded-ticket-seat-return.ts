import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createHash } from "node:crypto";
import type { PrismaService } from "../common/prisma.service";
import type { AuditService } from "../common/audit.service";
import type { AuthUser } from "../auth/auth.types";
import { assertPeopleLinksInBranch, requirePermission } from "../auth/record-scope";
import { submissionId } from "../common/submission-id";
import { readInvoiceForeignRefund } from "./foreign-invoice-refunds";
import { ticketSeatPublicSelection } from "./ticket-seat-bookings";
import { readFinancialAction } from "../finance/financial-action-proof";

export function refundedSeatReturnInput(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(k => !["reviewed", "inventoryReturnReference"].includes(k))) throw new BadRequestException("Review the completed refunds and inventory return reference");
  const input = raw as Record<string, unknown>;
  if (input.reviewed !== true || typeof input.inventoryReturnReference !== "string" || !input.inventoryReturnReference.trim() || input.inventoryReturnReference.length > 200 || /[\u0000-\u001f\u007f]/.test(input.inventoryReturnReference)) throw new BadRequestException("Enter the reviewed inventory return reference, at most 200 characters");
  return { reviewed: true as const, inventoryReturnReference: input.inventoryReturnReference.trim() };
}

/** Local inventory only: does not submit a provider cancellation or move money. */
export async function returnRefundedTicketSeats(db: PrismaService, audit: AuditService, user: AuthUser, id: string, raw: unknown, key: unknown) {
  if (!user.isSuperAdmin) throw new ForbiddenException("Global finance access required");
  for (const flag of [process.env.BUSINESS_WRITES_DISABLED, process.env.RECEIPT_WRITES_DISABLED]) if (flag && flag !== "false") throw new ServiceUnavailableException("Business writes are temporarily disabled");
  requirePermission(user, "ticket.edit");
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new BadRequestException("Select a valid seat reservation");
  const input = refundedSeatReturnInput(raw);
  const proofId = submissionId("refunded-ticket-seat-return", [user.id, id], key);
  const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  return db.$transaction(async tx => {
    const initial = await tx.ticketSeatBooking.findUnique({ where: { id }, select: { groupId: true } });
    if (!initial) throw new NotFoundException("Seat reservation unavailable");
    await tx.$queryRaw`SELECT id FROM "TicketGroup" WHERE id=${initial.groupId} FOR UPDATE`;
    const seat = await tx.ticketSeatBooking.findUniqueOrThrow({ where: { id } });
    const group = await tx.ticketGroup.findUniqueOrThrow({ where: { id: initial.groupId } });
    if (seat.groupId !== group.id) throw new ConflictException("Seat group changed; reload the reservation");
    await assertPeopleLinksInBranch(tx, { customerId: seat.customerId }, seat.branchId);
    const existing = await tx.auditLog.findUnique({ where: { id: proofId } });
    if (existing) {
      const after = existing.after as { fingerprint?: string } | null;
      if (existing.action !== "RETURN_REFUNDED_TICKET_SEATS" || existing.entityId !== id || existing.userId !== user.id || after?.fingerprint !== fingerprint || seat.status !== "RELEASED") throw new ConflictException("Seat return changed; recover the original submission");
      return tx.ticketSeatBooking.findUniqueOrThrow({ where: { id }, select: ticketSeatPublicSelection });
    }
    if (seat.status !== "BOOKED") throw new ConflictException("Use an active confirmed allocation; reload an already returned reservation");
    const creation = await tx.auditLog.findUnique({ where: { id } });
    const created = creation?.after as { fingerprint?: string } | null;
    if (creation?.action !== "HOLD_TICKET_SEATS" || created?.fingerprint !== seat.fingerprint) throw new ConflictException("Reservation creation proof needs review");
    await tx.$queryRaw`SELECT id FROM "TicketSale" WHERE "seatBookingId"=${id} ORDER BY id FOR UPDATE`;
    const tickets = await tx.ticketSale.findMany({ where: { seatBookingId: id }, orderBy: { id: "asc" }, take: 1001 });
    if (!tickets.length || tickets.length > seat.seats || tickets.length > 1000 || tickets.some(t => !["REFUNDED", "CANCELLED"].includes(t.status) || t.customerId !== seat.customerId || t.branchId !== seat.branchId || t.groupId !== group.id)) throw new ConflictException("Every issued ticket needs a complete reviewed refund or cancellation before seats can return");
    const refunds = [];
    for (const ticket of tickets) {
      if (ticket.status === "CANCELLED") {
        const plans = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "ReviewedInvoiceCancellation" WHERE data->>'kind'='ticket' AND data->>'sourceId'=${ticket.id} LIMIT 2`;
        if (plans.length !== 1) throw new ConflictException("Ticket cancellation proof is missing");
        const { data } = await readFinancialAction(tx, plans[0].id);
        if (data.action !== "CANCEL_PARTIAL_INVOICE" || data.branchId !== seat.branchId || data.evidence.kind !== "ticket" || data.evidence.sourceId !== ticket.id) throw new ConflictException("Ticket cancellation proof differs from this allocation");
        await tx.$queryRaw`SELECT validate_reviewed_cancellation(${plans[0].id},true)::text`;
        refunds.push({ ticketId: ticket.id, cancellationId: plans[0].id });
        continue;
      }
      const record = await tx.invoiceForeignRefund.findUnique({ where: { ticketSaleId: ticket.id }, select: { id: true } });
      if (!record) throw new ConflictException("Ticket refund proof is missing");
      const verified = await readInvoiceForeignRefund(tx, record.id);
      refunds.push({ ticketId: ticket.id, refundId: verified.id });
    }
    const tracked = await tx.ticketSeatBooking.aggregate({ where: { groupId: group.id, status: { in: ["HELD", "BOOKED"] } }, _sum: { seats: true } });
    if (!Number.isSafeInteger(seat.seats) || seat.seats < 1 || group.reservedSeats < seat.seats || group.reservedSeats < (tracked._sum.seats || 0) || group.reservedSeats > group.totalSeats) throw new ConflictException("Group inventory needs reconciliation");
    const afterReserved = group.reservedSeats - seat.seats;
    await tx.ticketGroup.update({ where: { id: group.id }, data: { reservedSeats: afterReserved } });
    const result = await tx.ticketSeatBooking.update({ where: { id }, data: { status: "RELEASED" }, select: ticketSeatPublicSelection });
    await audit.log({ db: tx, id: proofId, userId: user.id, action: "RETURN_REFUNDED_TICKET_SEATS", entity: "TicketSeatBooking", entityId: id,
      before: { status: seat.status, reservedSeats: group.reservedSeats },
      after: { status: "RELEASED", seats: seat.seats, groupId: group.id, reservedSeats: afterReserved, fingerprint, inventoryReturnReference: input.inventoryReturnReference, refunds } });
    return result;
  }, { timeout: 120000, maxWait: 10000 });
}
