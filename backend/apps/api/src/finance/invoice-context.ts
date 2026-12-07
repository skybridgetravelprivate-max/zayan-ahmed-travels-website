import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { can, type AuthUser } from "../auth/auth.types";
import { assertBranch, assertPeopleLinks, assertPeopleLinksInBranch } from "../auth/record-scope";
import type { PrismaService } from "../common/prisma.service";

export type InvoiceContextInput = { manualVoucherNo?: string; consultantId?: string; shirkaId?: string };
export type InvoiceContextKind = "TICKET" | "HOTEL" | "TRANSPORT" | "PACKAGE" | "GENERAL" | "VISA";

export function invoiceContextInput(raw: unknown): InvoiceContextInput | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !["manualVoucherNo", "consultantId", "shirkaId"].includes(key))) throw new BadRequestException("Invalid invoice commercial details");
  const input = raw as Record<string, unknown>;
  const text = (value: unknown, reference = false) => {
    if (value === undefined || value === "") return undefined;
    if (typeof value !== "string" || value.length > 100 || /[\u0000-\u001f\u007f]/.test(value) || (reference && !/^[A-Za-z0-9_-]{1,100}$/.test(value))) throw new BadRequestException("Use a valid invoice reference");
    return value.trim() || undefined;
  };
  const value = { manualVoucherNo: text(input.manualVoucherNo), consultantId: text(input.consultantId, true), shirkaId: text(input.shirkaId, true) };
  return Object.values(value).some(Boolean) ? value : undefined;
}

/** Called only after the parent is created, inside its posting/audit transaction. */
export async function writeInvoiceContext(tx: Prisma.TransactionClient, user: AuthUser, kind: InvoiceContextKind, sourceId: string, branchId: string | null | undefined, input?: InvoiceContextInput) {
  if (!input) return;
  if (!branchId) throw new BadRequestException("Select a branch for invoice commercial details");
  assertBranch(user, branchId);
  let consultantName: string | undefined, shirkaName: string | undefined;
  if (input.consultantId) {
    await tx.$queryRaw`SELECT id FROM "Consultant" WHERE id=${input.consultantId} FOR SHARE`;
    const row = await tx.consultant.findFirst({ where: { id: input.consultantId, status: "ACTIVE", deletedAt: null }, select: { name: true } });
    if (!row) throw new NotFoundException("Invoice consultant unavailable");
    consultantName = row.name;
  }
  if (input.shirkaId) {
    await tx.$queryRaw`SELECT id FROM "Shirka" WHERE id=${input.shirkaId} FOR SHARE`;
    const row = await tx.shirka.findFirst({ where: { id: input.shirkaId, status: "ACTIVE", deletedAt: null }, select: { name: true } });
    if (!row) throw new NotFoundException("Invoice Shirka unavailable");
    shirkaName = row.name;
  }
  const id = "ic_" + createHash("sha256").update(JSON.stringify([kind, sourceId])).digest("hex");
  await tx.invoiceContext.create({ data: { id, kind, sourceId, branchId, createdById: user.id, ...input, consultantName, shirkaName } });
}

export async function readInvoiceContext(db: PrismaService, user: AuthUser, rawKind: string, sourceId: string): Promise<{ manualVoucherNo: string | null; consultantName: string | null; shirkaName: string | null }> {
  if (typeof db.$transaction === "function") return db.$transaction(tx => readInvoiceContext(tx as PrismaService, user, rawKind, sourceId), { isolationLevel: "RepeatableRead" });
  const permissions: Record<InvoiceContextKind, [string, string]> = { TICKET: ["ticket.view", "ticket.create"], HOTEL: ["hotel.view", "hotel.booking"], TRANSPORT: ["transport.view", "transport.create"], PACKAGE: ["booking.view", "umrah.create"], GENERAL: ["account.view", "account.create"], VISA: ["account.view", "account.create"] };
  if (!Object.hasOwn(permissions, rawKind) || !/^[A-Za-z0-9_-]{1,100}$/.test(sourceId)) throw new BadRequestException("Invalid invoice reference");
  const kind = rawKind as InvoiceContextKind, [view, create] = permissions[kind];
  if ((!user.isSuperAdmin && ["GENERAL", "VISA"].includes(kind)) || (!can(user, view) && !can(user, create))) throw new ForbiddenException();
  const context = await db.invoiceContext.findUnique({ where: { kind_sourceId: { kind, sourceId } } });
  if (!context || (!can(user, view) && context.createdById !== user.id)) throw new NotFoundException();
  let branchId: string | null = null;
  const people: { customerId?: string | null; passengerId?: string | null }[] = [];
  if (kind === "TICKET") {
    const parent = await db.entryVoucher.findUnique({ where: { id: sourceId }, select: { branchId: true, tickets: { select: { customerId: true, passengerId: true, branchId: true }, take: 26 } } });
    if (!parent || !parent.tickets.length || parent.tickets.length > 25 || parent.tickets.some(row => row.branchId !== parent.branchId)) throw new NotFoundException();
    branchId = parent.branchId; people.push(...parent.tickets);
  } else if (kind === "TRANSPORT") {
    const parent = await db.transportInvoice.findUnique({ where: { id: sourceId }, select: { branchId: true, bookings: { select: { customerId: true, passengerId: true, branchId: true }, take: 26 } } });
    if (!parent || !parent.bookings.length || parent.bookings.length > 25 || parent.bookings.some(row => row.branchId !== parent.branchId)) throw new NotFoundException();
    branchId = parent.branchId; people.push(...parent.bookings);
  } else if (kind === "HOTEL") {
    const parent = await db.hotelBooking.findUnique({ where: { id: sourceId }, select: { branchId: true, customerId: true, passengerId: true } });
    if (!parent) throw new NotFoundException(); branchId = parent.branchId; people.push(parent);
  } else if (kind === "PACKAGE") {
    const parent = await db.umrahBooking.findUnique({ where: { id: sourceId }, select: { branchId: true, customerId: true } });
    if (!parent) throw new NotFoundException(); branchId = parent.branchId; people.push(parent);
  } else {
    const parent = await db.serviceInvoice.findUnique({ where: { id: sourceId }, select: { branchId: true, customerId: true, kind: true } });
    if (!parent || parent.kind !== kind) throw new NotFoundException(); branchId = parent.branchId; people.push(parent);
  }
  if (branchId !== context.branchId) throw new NotFoundException();
  assertBranch(user, branchId);
  for (const row of people) { await assertPeopleLinks(db, user, row); await assertPeopleLinksInBranch(db, row, branchId); }
  return { manualVoucherNo: context.manualVoucherNo, consultantName: context.consultantName, shirkaName: context.shirkaName };
}
