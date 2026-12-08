import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import type { AuditService } from "../common/audit.service";
import type { AuthUser } from "../auth/auth.types";
import { requirePermission } from "../auth/record-scope";
import { submissionId } from "../common/submission-id";
import { flightLegsInput, type FlightLeg } from "./flight-legs";

function ref(id: string) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new BadRequestException("Select a valid group");
  return id;
}
export function groupFlightSnapshot(value: unknown): FlightLeg[] {
  if (value == null) return [];
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !["version", "flights"].includes(key)) || (value as { version?: unknown }).version !== 1) throw new ConflictException("Stored group itinerary needs review");
  const flights = (value as { flights?: unknown }).flights;
  if (!Array.isArray(flights)) throw new ConflictException("Stored group itinerary needs review");
  return flightLegsInput(flights);
}
export function groupItineraryInput(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !["revision", "flights", "reviewed"].includes(key))) throw new BadRequestException("Invalid itinerary");
  const body = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(body.revision) || Number(body.revision) < 0 || Number(body.revision) >= 2147483647 || body.reviewed !== true || !Array.isArray(body.flights)) throw new BadRequestException("Review the itinerary and its current revision");
  return { revision: body.revision as number, flights: body.flights.length ? flightLegsInput(body.flights) : [], reviewed: true };
}
const proofId = (user: AuthUser, id: string, key: unknown) => submissionId("group-itinerary", [user.id, id], key);
function savedProof(value: unknown, id: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ConflictException("Saved itinerary evidence needs review");
  const data = value as Record<string, unknown>;
  if (!Number.isSafeInteger(data.revision) || Number(data.revision) < 1 || typeof data.groupNumber !== "string" || !Array.isArray(data.flights) || typeof data.requestHash !== "string" || !/^[a-f0-9]{64}$/.test(data.requestHash)) throw new ConflictException("Saved itinerary evidence needs review");
  return { id, groupNumber: data.groupNumber, revision: data.revision as number, flights: data.flights.length ? flightLegsInput(data.flights) : [] };
}
export async function ticketGroupItinerary(db: PrismaService, user: AuthUser, id: string) {
  requirePermission(user, "ticket.view");
  const row = await db.ticketGroup.findUnique({ where: { id: ref(id) }, select: { id: true, groupNumber: true, itineraryRevision: true, flightItinerary: true } });
  if (!row) throw new NotFoundException();
  return { id: row.id, groupNumber: row.groupNumber, revision: row.itineraryRevision, flights: groupFlightSnapshot(row.flightItinerary) };
}
export async function saveTicketGroupItinerary(db: PrismaService, audit: AuditService, user: AuthUser, id: string, raw: unknown, key: unknown) {
  requirePermission(user, "ticket.view"); requirePermission(user, "ticket.edit"); ref(id);
  if (process.env.BUSINESS_WRITES_DISABLED === "true") throw new ServiceUnavailableException("Business writes are disabled");
  const input = groupItineraryInput(raw), auditId = proofId(user, id, key), requestHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "TicketGroup" WHERE id=${id} FOR UPDATE`;
    const row = await tx.ticketGroup.findUnique({ where: { id } });
    if (!row) throw new NotFoundException();
    const prior = await tx.auditLog.findUnique({ where: { id: auditId } });
    if (prior) {
      if (prior.userId !== user.id || prior.entityId !== id || prior.entity !== "TicketGroup" || prior.action !== "SET_TICKET_GROUP_ITINERARY" || !prior.after || typeof prior.after !== "object" || Array.isArray(prior.after) || prior.after.requestHash !== requestHash) throw new ConflictException("Retry the original itinerary or reload its current revision");
      return savedProof(prior.after, id);
    }
    if (input.revision !== row.itineraryRevision) throw new ConflictException("Group itinerary changed. Reload before saving");
    const beforeFlights = groupFlightSnapshot(row.flightItinerary);
    const revision = row.itineraryRevision + 1;
    await tx.ticketGroup.update({ where: { id }, data: { flightItinerary: input.flights.length ? { version: 1, flights: input.flights } : Prisma.DbNull, itineraryRevision: revision } });
    await audit.log({ id: auditId, db: tx, userId: user.id, action: "SET_TICKET_GROUP_ITINERARY", entity: "TicketGroup", entityId: id, before: { revision: row.itineraryRevision, flights: beforeFlights }, after: { requestHash, revision, groupNumber: row.groupNumber, flights: input.flights } });
    return { id, groupNumber: row.groupNumber, revision, flights: input.flights };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15000 });
}
export async function recoverTicketGroupItinerary(db: PrismaService, user: AuthUser, id: string, key: unknown) {
  requirePermission(user, "ticket.view"); requirePermission(user, "ticket.edit"); ref(id);
  const prior = await db.auditLog.findUnique({ where: { id: proofId(user, id, key) } });
  if (!prior || prior.userId !== user.id || prior.entityId !== id || prior.entity !== "TicketGroup" || prior.action !== "SET_TICKET_GROUP_ITINERARY" || !await db.ticketGroup.findUnique({ where: { id }, select: { id: true } })) throw new NotFoundException();
  return savedProof(prior.after, id);
}
