import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { assertCan, type AuthUser } from "../auth/auth.types";
import { assertBranch, assertPeopleLinks, assertPeopleLinksInBranch } from "../auth/record-scope";
import type { PrismaService } from "../common/prisma.service";
import type { AuditService } from "../common/audit.service";
import { PACKAGE_LINK_TYPES, assertPackageLinkSource, type PackageLinkKind } from "./package-link-policy";
import { storedPackageFinancials } from "./stored-package-voucher";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const ref = (value: unknown) => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new BadRequestException("Select a valid booking");
  return value;
};

async function parentWithComponent(tx: Prisma.TransactionClient, user: AuthUser, id: string, index: number) {
  await tx.$queryRaw`SELECT id FROM "UmrahBooking" WHERE id = ${id} FOR UPDATE`;
  const parent = await tx.umrahBooking.findUnique({ where: { id } });
  if (!parent || !parent.packageSubmissionHash) throw new NotFoundException("Package voucher unavailable");
  assertBranch(user, parent.branchId);
  await assertPeopleLinks(tx, user, parent);
  await assertPeopleLinksInBranch(tx, parent, parent.branchId);
  const financials = storedPackageFinancials(parent.packageComponents);
  if (!financials || !financials.net.equals(parent.net) || !financials.cost.equals(parent.cost)) throw new ConflictException("Package amounts require review");
  const component = financials.components[index];
  if (!component || component.kind === "VISA") throw new BadRequestException("Select a ticket, hotel or transport component");
  return { parent, component, componentHash: hash([id, index, component]) };
}

async function sourceWithEvidence(tx: Prisma.TransactionClient, kind: PackageLinkKind, id: string) {
  const config = PACKAGE_LINK_TYPES[kind];
  // Table identifiers come exclusively from the fixed map, never from caller text.
  await tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw('"' + config.table + '"')} WHERE id = ${id} FOR UPDATE`);
  const source = kind === "TICKET" ? await tx.ticketSale.findUnique({ where: { id } }) : kind === "HOTEL" ? await tx.hotelBooking.findUnique({ where: { id } }) : await tx.transportBooking.findUnique({ where: { id } });
  if (!source) throw new NotFoundException("Operational booking unavailable");
  if (await tx.receipt.count({ where: { [config.field]: id } }) || await tx.journalEntry.count({ where: { sourceId: id, module: { in: [...config.modules] } } })) throw new ConflictException("This booking already has separate financial history");
  if (kind === "TICKET" && (await tx.ticketRefund.count({ where: { ticketId: id } }) || await tx.ticketReissue.count({ where: { OR: [{ originalTicketId: id }, { newTicketId: id }] } }))) throw new ConflictException("Ticket financial history requires review");
  return source;
}

/** Explicit post-financial linking; never edits prices or posts a child journal. */
export async function linkPackageComponent(db: PrismaService, audit: AuditService, user: AuthUser, parentId: string, raw: unknown) {
  assertCan(user, "umrah.edit");
  ref(parentId);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequestException("Review the component booking");
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some(key => !["componentIndex", "bookingId", "reviewed"].includes(key)) || body.reviewed !== true || !Number.isSafeInteger(body.componentIndex) || Number(body.componentIndex) < 0 || Number(body.componentIndex) > 99) throw new BadRequestException("Review one package component and its operational booking");
  const index = Number(body.componentIndex), targetId = ref(body.bookingId);
  return db.$transaction(async tx => {
    const { parent, component, componentHash } = await parentWithComponent(tx, user, parentId, index);
    const kind = component.kind as PackageLinkKind, config = PACKAGE_LINK_TYPES[kind];
    assertCan(user, config.permission);
    const requestHash = hash([parentId, index, kind, targetId, componentHash]);
    const existing = await tx.packageComponentLink.findUnique({ where: { bookingId_componentIndex: { bookingId: parentId, componentIndex: index } } });
    if (existing) {
      if (existing.requestHash !== requestHash || existing.componentHash !== componentHash) throw new ConflictException("This component is already linked; its booking cannot be replaced");
      const source = await sourceWithEvidence(tx, kind, targetId);
      assertPackageLinkSource(kind, source, parent, component, false);
      return { id: existing.id, componentIndex: index, kind, bookingId: targetId };
    }
    if (String(parent.status) === "CANCELLED") throw new ConflictException("A cancelled package cannot acquire bookings");
    const source = await sourceWithEvidence(tx, kind, targetId);
    await assertPeopleLinks(tx, user, source);
    await assertPeopleLinksInBranch(tx, source, parent.branchId);
    assertPackageLinkSource(kind, source, parent, component);
    const occupied = await tx.packageComponentLink.findFirst({ where: { [config.field]: targetId } });
    if (occupied) throw new ConflictException("This operational booking already belongs to a package component");
    const id = "pcl_" + hash([parentId, index]);
    await tx.packageComponentLink.create({ data: { id, bookingId: parentId, componentIndex: index, kind, [config.field]: targetId, componentHash, requestHash, createdById: user.id } });
    await audit.log({ db: tx, userId: user.id, action: "LINK_PACKAGE_COMPONENT", entity: "UmrahBooking", entityId: parentId, after: { componentIndex: index, kind, bookingId: targetId } });
    return { id, componentIndex: index, kind, bookingId: targetId };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 10000, timeout: 30000 });
}

export async function readPackageComponentLinks(db: PrismaService, user: AuthUser, parentId: string) {
  assertCan(user, "umrah.view"); ref(parentId);
  return db.$transaction(async tx => {
    const parent = await tx.umrahBooking.findUnique({ where: { id: parentId } });
    if (!parent || !parent.packageSubmissionHash) throw new NotFoundException("Package voucher unavailable");
    assertBranch(user, parent.branchId);
    await assertPeopleLinks(tx, user, parent);
    await assertPeopleLinksInBranch(tx, parent, parent.branchId);
    const financials = storedPackageFinancials(parent.packageComponents);
    if (!financials || !financials.net.equals(parent.net) || !financials.cost.equals(parent.cost)) throw new ConflictException("Package amounts require review");
    const links = await tx.packageComponentLink.findMany({ where: { bookingId: parentId }, orderBy: { componentIndex: "asc" } });
    const rows = [];
    for (const link of links) {
      const kind = link.kind as PackageLinkKind, config = PACKAGE_LINK_TYPES[kind], component = financials.components[link.componentIndex];
      if (!config || !component || component.kind !== kind || link.componentHash !== hash([parentId, link.componentIndex, component])) throw new ConflictException("Package booking link requires review");
      assertCan(user, config.permission);
      const targetId = link[config.field];
      if (!targetId || link.requestHash !== hash([parentId, link.componentIndex, kind, targetId, link.componentHash])) throw new ConflictException("Package booking link requires review");
      const source = await sourceWithEvidence(tx, kind, targetId);
      assertPackageLinkSource(kind, source, parent, component, false);
      const reference = "ticketNumber" in source ? source.ticketNumber : source.bookingNumber;
      rows.push({ componentIndex: link.componentIndex, kind, bookingId: targetId, reference, billing: "PACKAGE" });
    }
    return { bookingNumber: parent.bookingNumber, components: financials.components.map((component, componentIndex) => ({ componentIndex, kind: component.kind, description: component.description })), links: rows };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 10000, timeout: 30000 });
}

/** Call only after the document's existing source-owner authorization. */
export async function packageBillingReference(db: PrismaService, kind: PackageLinkKind, sourceId: string) {
  return db.$transaction(async tx => {
    const config = PACKAGE_LINK_TYPES[kind];
    const link = await tx.packageComponentLink.findFirst({ where: { [config.field]: sourceId }, include: { booking: true } });
    if (!link) return null;
    const parent = link.booking, parsed = storedPackageFinancials(parent.packageComponents), component = parsed?.components[link.componentIndex];
    if (!parent.packageSubmissionHash || !parsed || !parsed.net.equals(parent.net) || !parsed.cost.equals(parent.cost) || !component || component.kind !== kind || link.kind !== kind || link.componentHash !== hash([parent.id, link.componentIndex, component]) || link.requestHash !== hash([parent.id, link.componentIndex, kind, sourceId, link.componentHash])) throw new ConflictException("Package billing reference requires review");
    const source = await sourceWithEvidence(tx, kind, sourceId);
    assertPackageLinkSource(kind, source, parent, component, false);
    return parent.bookingNumber;
  });
}
