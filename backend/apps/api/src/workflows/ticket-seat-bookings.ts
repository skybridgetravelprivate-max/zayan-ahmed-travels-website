import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import type { SequenceService } from "../common/sequence.service";
import type { AuditService } from "../common/audit.service";
import type { AuthUser } from "../auth/auth.types";
import { assertBranch, assertPeopleLinks, assertPeopleLinksInBranch, branchWhere, customerBranchWhere, requirePermission } from "../auth/record-scope";
import { submissionId } from "../common/submission-id";
import { businessDate } from "../crm/business-day";
import { groupFlightSnapshot } from "./ticket-group-itinerary";

function ref(value: unknown) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new BadRequestException("Select a valid group, branch and customer");
  return value;
}
export function seatBookingInput(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(k => !["groupId", "branchId", "customerId", "seats", "notes"].includes(k))) throw new BadRequestException("Invalid seat booking");
  const input = raw as Record<string, unknown>;
  const groupId = ref(input.groupId), customerId = ref(input.customerId), branchId = input.branchId === undefined ? undefined : ref(input.branchId);
  if (typeof input.seats !== "number" || !Number.isSafeInteger(input.seats) || input.seats < 1 || input.seats > 1000) throw new BadRequestException("Reserve 1–1000 whole seats");
  if (input.notes !== undefined && (typeof input.notes !== "string" || input.notes.length > 2000 || /[\u0000-\u001f\u007f]/.test(input.notes))) throw new BadRequestException("Notes must be plain text, at most 2000 characters");
  return { groupId, customerId, branchId, seats: input.seats, notes: typeof input.notes === "string" ? input.notes.trim() : "" };
}
const publicBooking = { _count: { select: { tickets: { where: { status: { not: "REISSUED" as const } } } } }, id: true, bookingNumber: true, groupId: true, customerId: true, branchId: true, seats: true, status: true, notes: true, flightItinerary: true, createdAt: true, updatedAt: true, group: { select: { groupNumber: true, supplierId: true, airlineId: true, sector: true, departureDate: true } }, customer: { select: { fullName: true } } } as const;
const scope = (user: AuthUser) => ({ ...branchWhere(user), customer: customerBranchWhere(user) });
const creationId = (user: AuthUser, key: unknown) => "tsb_" + submissionId("ticket-seats", [user.id], key).split(":")[1];
export { publicBooking as ticketSeatPublicSelection };

/** Read only: a seat allocation record is never a ticket or payment confirmation. */
export async function ticketSeatBookingDetails(db: PrismaService, user: AuthUser, id: string) {
  requirePermission(user, "ticket.view");
  const row = await db.ticketSeatBooking.findFirst({ where: { id: ref(id), ...scope(user) }, select: publicBooking });
  if (!row) throw new NotFoundException();
  if (!["HELD", "BOOKED", "RELEASED"].includes(row.status) || !Number.isSafeInteger(row.seats) || row.seats < 1 || row.seats > 1000) throw new ConflictException("Booking details need reconciliation");
  groupFlightSnapshot(row.flightItinerary);
  return row;
}

/** Manual inventory holds/confirmation only: no ticket issuance, payment or supplier confirmation. */
export async function holdTicketSeats(db: PrismaService, seq: SequenceService, audit: AuditService, user: AuthUser, raw: unknown, key: unknown) {
  const input = seatBookingInput(raw), id = creationId(user, key), branchId = input.branchId || user.defaultBranchId;
  if (!branchId) throw new BadRequestException("Select a booking branch");
  assertBranch(user, branchId);
  const fingerprint = createHash("sha256").update(JSON.stringify({ ...input, branchId })).digest("hex");
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id},31))::text`;
    await tx.$queryRaw`SELECT id FROM "TicketGroup" WHERE id=${input.groupId} FOR UPDATE`;
    const group = await tx.ticketGroup.findUnique({ where: { id: input.groupId } });
    if (!group) throw new NotFoundException("Group unavailable");
    const prior = await tx.ticketSeatBooking.findFirst({ where: { id, ...scope(user) } });
    const proof = await tx.auditLog.findUnique({ where: { id } });
    if (prior || proof) {
      if (!prior || !proof || prior.fingerprint !== fingerprint || !proof.after || typeof proof.after !== "object" || Array.isArray(proof.after) || proof.after.fingerprint !== fingerprint) throw new ConflictException("Earlier seat booking cannot be recovered with these details");
      return tx.ticketSeatBooking.findUniqueOrThrow({ where: { id }, select: publicBooking });
    }
    const branch = await tx.branch.findFirst({ where: { id: branchId, status: "ACTIVE" } });
    if (!branch) throw new NotFoundException("Branch unavailable");
    await tx.$queryRaw`SELECT id FROM "Customer" WHERE id=${input.customerId} FOR SHARE`;
    const customer = await tx.customer.findFirst({ where: { id: input.customerId, deletedAt: null } });
    if (!customer) throw new NotFoundException("Customer unavailable");
    if (customer.leadId) await tx.$queryRaw`SELECT id FROM "Lead" WHERE id=${customer.leadId} FOR SHARE`;
    await assertPeopleLinks(tx, user, input); await assertPeopleLinksInBranch(tx, input, branchId);
    if (group.status !== "OPEN") throw new BadRequestException("Group is not open for reservations");
    if (!Number.isSafeInteger(group.totalSeats) || group.totalSeats < 0 || group.reservedSeats < 0 || group.reservedSeats > group.totalSeats) throw new ConflictException("Group inventory needs reconciliation");
    const tracked = await tx.ticketSeatBooking.aggregate({ where: { groupId: group.id, status: { in: ["HELD", "BOOKED"] } }, _sum: { seats: true } });
    if ((tracked._sum.seats || 0) > group.reservedSeats) throw new ConflictException("Group inventory needs reconciliation");
    if (input.seats > group.totalSeats - group.reservedSeats) throw new BadRequestException("Not enough available seats");
    const flights = groupFlightSnapshot(group.flightItinerary);
    const row = await tx.ticketSeatBooking.create({ data: { id, bookingNumber: await seq.next("ticket-seat-booking", "ZAT-GB", tx), groupId: input.groupId, customerId: input.customerId, branchId, createdById: user.id, seats: input.seats, notes: input.notes, fingerprint, ...(flights.length ? { flightItinerary: { version: 1, flights } } : {}) }, select: publicBooking });
    await tx.ticketGroup.update({ where: { id: input.groupId }, data: { reservedSeats: { increment: input.seats } } });
    await audit.log({ id, db: tx, userId: user.id, action: "HOLD_TICKET_SEATS", entity: "TicketSeatBooking", entityId: id, after: { fingerprint, groupId: input.groupId, seats: input.seats } });
    return row;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15000 });
}

export async function changeTicketSeatBooking(db: PrismaService, audit: AuditService, user: AuthUser, id: string, action: "confirm" | "release", key: unknown) {
  ref(id);
  const proofId = submissionId("ticket-seats-" + action, [user.id, id], key);
  return db.$transaction(async tx => {
    const existing = await tx.ticketSeatBooking.findFirst({ where: { id, ...scope(user) } });
    if (!existing) throw new NotFoundException();
    // Same lock order as holding: group before booking, for every branch/customer.
    await tx.$queryRaw`SELECT id FROM "TicketGroup" WHERE id=${existing.groupId} FOR UPDATE`;
    const row = await tx.ticketSeatBooking.findFirst({ where: { id, ...scope(user) } });
    const group = await tx.ticketGroup.findUniqueOrThrow({ where: { id: existing.groupId } });
    if (!row) throw new NotFoundException();
    const proof = await tx.auditLog.findUnique({ where: { id: proofId } });
    if (proof) return tx.ticketSeatBooking.findUniqueOrThrow({ where: { id }, select: publicBooking });
    const creation = await tx.auditLog.findUnique({ where: { id } });
    if (!creation || !creation.after || typeof creation.after !== "object" || Array.isArray(creation.after) || creation.after.fingerprint !== row.fingerprint) throw new ConflictException("Booking audit evidence needs reconciliation");
    if (action === "confirm" && row.status === "RELEASED") throw new ConflictException("Released seats cannot be confirmed; make a new reservation");
    if (action === "confirm" && group.status !== "OPEN") throw new ConflictException("Reopen the group before confirming seats");
    if (!["HELD", "BOOKED", "RELEASED"].includes(row.status)) throw new ConflictException("Booking status needs reconciliation");
    const tracked = await tx.ticketSeatBooking.aggregate({ where: { groupId: group.id, status: { in: ["HELD", "BOOKED"] } }, _sum: { seats: true } });
    if ((tracked._sum.seats || 0) > group.reservedSeats || group.reservedSeats < 0 || group.reservedSeats > group.totalSeats) throw new ConflictException("Group inventory needs reconciliation");
    if (action === "release" && row.status !== "RELEASED") {
      if (await tx.ticketSale.count({ where: { seatBookingId: row.id } })) throw new ConflictException("Issued allocation seats require ticket reconciliation before release");
      if (group.reservedSeats < row.seats || group.reservedSeats > group.totalSeats) throw new ConflictException("Group inventory needs reconciliation");
      await tx.ticketGroup.update({ where: { id: group.id }, data: { reservedSeats: { decrement: row.seats } } });
    }
    const result = await tx.ticketSeatBooking.update({ where: { id }, data: { status: action === "confirm" ? "BOOKED" : "RELEASED" }, select: publicBooking });
    await audit.log({ id: proofId, db: tx, userId: user.id, action: action === "confirm" ? "CONFIRM_TICKET_SEATS" : "RELEASE_TICKET_SEATS", entity: "TicketSeatBooking", entityId: id, before: { status: row.status }, after: { status: result.status, seats: row.seats } });
    return result;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15000 });
}

export async function listTicketSeatBookings(db: PrismaService, user: AuthUser, query: Record<string, string>) {
  requirePermission(user, "ticket.view");
  if (Object.entries(query).some(([key, value]) => !["page", "groupId", "status", "sector", "dateFrom", "dateTo"].includes(key) || typeof value !== "string")) throw new BadRequestException("Invalid booking filters");
  const page = Number(query.page || "1");
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new BadRequestException("Select a valid booking page");
  const status = query.status || "", sector = (query.sector || "").trim();
  if (status && !["HELD", "BOOKED", "RELEASED"].includes(status)) throw new BadRequestException("Select a valid booking status");
  if (sector.length > 80 || /[\u0000-\u001f\u007f]/.test(sector)) throw new BadRequestException("Sector must be plain text, at most 80 characters");
  let createdAt: { gte: Date; lt: Date } | undefined;
  if (query.dateFrom || query.dateTo) {
    try {
      const gte = businessDate("UTC", query.dateFrom || ""), lt = businessDate("UTC", query.dateTo || "", true);
      if (lt <= gte || lt.getTime() - gte.getTime() > 366 * 86400000) throw new Error("range");
      createdAt = { gte, lt };
    } catch { throw new BadRequestException("Select both UTC creation dates, in order, within 366 days"); }
  }
  const where: Prisma.TicketSeatBookingWhereInput = { ...scope(user), ...(query.groupId ? { groupId: ref(query.groupId) } : {}), ...(status ? { status } : {}), ...(sector ? { group: { sector: { contains: sector, mode: "insensitive" } } } : {}), ...(createdAt ? { createdAt } : {}) };
  const [total, rows] = await db.$transaction([db.ticketSeatBooking.count({ where }), db.ticketSeatBooking.findMany({ where, select: publicBooking, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * 25, take: 25 })], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  return { rows, total, page, pageSize: 25 };
}

export async function recoverTicketSeatBooking(db: PrismaService, user: AuthUser, key: unknown) {
  const id = creationId(user, key);
  const row = await db.ticketSeatBooking.findFirst({ where: { id, createdById: user.id, ...scope(user) }, select: { ...publicBooking, fingerprint: true } });
  if (!row) throw new NotFoundException();
  const proof = await db.auditLog.findUnique({ where: { id }, select: { after: true } });
  if (!proof || !proof.after || typeof proof.after !== "object" || Array.isArray(proof.after) || proof.after.fingerprint !== row.fingerprint) throw new ConflictException("Booking audit evidence needs reconciliation");
  const { fingerprint: privateFingerprint, ...result } = row;
  void privateFingerprint;
  return result;
}

export async function ticketSeatAvailability(db: PrismaService, id: string) {
  const row = await db.ticketGroup.findUnique({ where: { id: ref(id) }, select: { id: true, groupNumber: true, sector: true, departureDate: true, returnDate: true, status: true, totalSeats: true, reservedSeats: true } });
  if (!row) throw new NotFoundException();
  const valid = row.totalSeats >= 0 && row.reservedSeats >= 0 && row.reservedSeats <= row.totalSeats;
  return { ...row, availableSeats: valid ? row.totalSeats - row.reservedSeats : null, needsReconciliation: !valid };
}
