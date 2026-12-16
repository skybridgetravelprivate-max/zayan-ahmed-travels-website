import { isSerializationConflict } from "../common/serialization-conflict";
import { lockFollowUpLeads, refreshFollowUpLeads } from "../crm/follow-up-state";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../common/prisma.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { AuthUser, can } from "../auth/auth.types";
import { RESOURCES, actionPermission } from "./registry";
import {
  assertPassengerBranch,
  assertPeopleLinks,
  assertPeopleLinksInBranch,
  assertRecordBranch,
} from "../auth/record-scope";
import {
  authorizeDocumentOwner,
  authorizeStoredDocument,
} from "../documents/document-scope";
import { Prisma } from "@prisma/client";
import { assertHotelRoomLinks } from "../reservation/hotel-links";
import { MANAGEMENT, fieldsFor, parseFields } from "./resource-contract";
import { resourceScope, validateResourceLinks } from "./resource-scope";

function redactSecrets(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  const out: Record<string, unknown> = {
    ...(value as Record<string, unknown>),
  };
  delete out.password;
  delete out.passwordHash;
  delete out.refreshTokenHash;
  delete out.tokenHash;
  delete out.fingerprint;
  delete out.submissionFingerprint;
  delete out.requestHash;
  delete out.packageSubmissionHash;
  for (const key of Object.keys(out)) out[key] = redactSecrets(out[key]);
  return out;
}

@Injectable()
export class ResourcesService {
  constructor(
    private prisma: PrismaService,
    private seq: SequenceService,
    private audit: AuditService,
  ) {}

  meta(resource: string) {
    const m = RESOURCES[resource];
    if (!m) throw new NotFoundException("Unknown resource");
    return m;
  }

  delegate(resource: string) {
    const m = this.meta(resource);
    const d = (this.prisma as unknown as Record<string, unknown>)[m.model] as {
      findMany: (args?: unknown) => Promise<Record<string, unknown>[]>;
      findUnique: (args?: unknown) => Promise<Record<string, unknown> | null>;
      count: (args?: unknown) => Promise<number>;
      create: (args?: unknown) => Promise<Record<string, unknown>>;
      update: (args?: unknown) => Promise<Record<string, unknown>>;
      delete: (args?: unknown) => Promise<Record<string, unknown>>;
    };
    if (!d) throw new NotFoundException("Model missing");
    return d;
  }

  private assert(
    user: AuthUser,
    resource: string,
    action: "view" | "create" | "edit" | "delete",
  ) {
    if (resource === "cms-pages" && action !== "view")
      throw new ForbiddenException(
        "Use the Website editor and reviewed publishing workflow",
      );
    if (resource === "tickets" && (action === "edit" || action === "delete"))
      throw new ForbiddenException("Use the transactional ticket workflows");
    if (resource === "documents" && action !== "view")
      throw new ForbiddenException(
        "Use the authorized document upload endpoint",
      );
    if (resource === "audit-logs" && action !== "view")
      throw new ForbiddenException("Audit records are read-only");
    if (
      [
        "journals",
        "receipts",
        "payments",
        "expenses",
        "ticket-refunds",
      ].includes(resource) &&
      action !== "view"
    )
      throw new ForbiddenException("Use the transactional finance endpoints");
    if (
      ["roles", "users"].includes(resource) &&
      action !== "view" &&
      !user.isSuperAdmin
    )
      throw new ForbiddenException(
        "Only super administrators may modify roles",
      );
    if (action !== "view") {
      const spec = MANAGEMENT[resource];
      if (
        !spec?.write ||
        (action === "create" && spec.create === false) ||
        (["roles", "users"].includes(resource) && action === "delete")
      )
        throw new ForbiddenException(
          "Use the dedicated workflow for this operation",
        );
      if (spec.superOnly && !user.isSuperAdmin) throw new ForbiddenException();
    }
    const perm = actionPermission(this.meta(resource), action);
    if (
      !can(user, perm) &&
      !can(user, `${this.meta(resource).permission}.${action}`)
    ) {
      if (perm === "user.manage" && can(user, "user.manage")) return;
      if (!can(user, perm)) throw new ForbiddenException(perm);
    }
  }

  private allowedBranchIds(user: AuthUser) {
    if (user.isSuperAdmin) return null;
    const ids = [...user.branchIds];
    if (user.defaultBranchId && !ids.includes(user.defaultBranchId))
      ids.push(user.defaultBranchId);
    return ids;
  }

  private branchWhere(
    user: AuthUser,
    meta: ReturnType<ResourcesService["meta"]>,
    extra: Record<string, unknown> = {},
  ) {
    const resource = Object.keys(RESOURCES).find(
      (key) => RESOURCES[key] === meta,
    )!;
    // Document lists are separately scoped to an authorized owner before querying.
    if (resource === "documents") return extra;
    return { ...extra, ...resourceScope(user, resource) };
  }

  private async assertRowBranch(
    user: AuthUser,
    meta: ReturnType<ResourcesService["meta"]>,
    row: Record<string, unknown>,
  ) {
    this.branchWhere(user, meta);
    if (meta.model === "storedDocument")
      await authorizeStoredDocument(this.prisma, user, row);
    if (meta.model === "passengerDocument")
      await assertRecordBranch(this.prisma, user, "passenger", row.passengerId);
    if (meta.model === "ticketRefund")
      await assertRecordBranch(this.prisma, user, "ticketSale", row.ticketId);
    if (meta.model === "customer" && row.leadId)
      await assertRecordBranch(this.prisma, user, "lead", row.leadId);
    if (meta.model === "passenger")
      await assertPassengerBranch(this.prisma, user, row.customerId);
    if (!user.isSuperAdmin && ["followUp", "task"].includes(meta.model)) {
      if (row.leadId)
        await assertRecordBranch(this.prisma, user, "lead", row.leadId);
      if (row.customerId)
        await assertRecordBranch(this.prisma, user, "customer", row.customerId);
      if (!row.leadId && !row.customerId && row.assignedUserId !== user.id)
        throw new NotFoundException();
    }
    if (!user.isSuperAdmin && meta.model === "ticketReissue")
      await assertRecordBranch(
        this.prisma,
        user,
        "ticketSale",
        row.originalTicketId,
      );
    if (
      !user.isSuperAdmin &&
      meta.model === "notification" &&
      row.userId !== user.id
    )
      throw new NotFoundException();
    if (!meta.branchField || user.isSuperAdmin) return;
    const ids = this.allowedBranchIds(user) ?? [];
    const bid = row[meta.branchField];
    if (typeof bid !== "string" || !ids.includes(bid))
      throw new NotFoundException();
  }

  async list(resource: string, user: AuthUser, query: Record<string, string>) {
    this.assert(user, resource, "view");
    const meta = this.meta(resource);
    if (resource === "documents" && !user.isSuperAdmin) {
      if (!query.entityType || !query.entityId)
        throw new ForbiddenException("Select an authorized document owner");
      await authorizeDocumentOwner(
        this.prisma,
        user,
        query.entityType,
        query.entityId,
      );
    }
    const page = Math.max(1, Number(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize ?? 20)));
    const where: Record<string, unknown> = this.branchWhere(user, meta);
    if (query.status) where.status = query.status;
    if (query.branchId && meta.branchField) {
      const ids = this.allowedBranchIds(user);
      if (ids && !ids.includes(query.branchId)) throw new ForbiddenException();
      where[meta.branchField] = query.branchId;
    }
    if (query.q && meta.search?.length) {
      where.OR = meta.search.map((f) => ({
        [f]: { contains: query.q, mode: "insensitive" },
      }));
    }
    const blocked = new Set([
      "page",
      "pageSize",
      "q",
      "sort",
      "dir",
      "password",
      "passwordHash",
      "fingerprint",
      "submissionFingerprint",
      "requestHash",
      "packageSubmissionHash",
      "refreshTokenHash",
      "tokenHash",
      "OR",
      "AND",
      "NOT",
    ]);
    for (const [k, v] of Object.entries(query)) {
      if (blocked.has(k) || v === undefined || v === "") continue;
      if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(k)) continue;
      if (where[k] === undefined) where[k] = v;
    }
    const sortRaw = query.sort ?? meta.defaultSort ?? "createdAt";
    const sort = /^[a-zA-Z][a-zA-Z0-9_]*$/.test(sortRaw)
      ? sortRaw
      : "createdAt";
    const dir = query.dir === "asc" ? "asc" : "desc";
    const d = this.delegate(resource);
    const [data, total] = await Promise.all([
      d.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { [sort]: dir },
      }),
      d.count({ where }),
    ]);
    const sanitized =
      resource === "users"
        ? data.map((u) => ({ ...u, passwordHash: undefined }))
        : data;
    return { data: redactSecrets(sanitized), total, page, pageSize };
  }

  async get(resource: string, id: string, user: AuthUser) {
    this.assert(user, resource, "view");
    const meta = this.meta(resource);
    const include =
      resource === "leads"
        ? {
            assignedUser: true,
            assignedAgent: true,
            followUps: true,
            quotations: {
              where: this.branchWhere(user, this.meta("quotations")),
            },
          }
        : resource === "customers"
          ? {
              quotations: {
                where: this.branchWhere(user, this.meta("quotations")),
              },
              umrahBookings: {
                where: this.branchWhere(user, this.meta("umrah-bookings")),
              },
              tickets: { where: this.branchWhere(user, this.meta("tickets")) },
            }
          : undefined;
    const row = await this.delegate(resource).findUnique({
      where: { id },
      ...(include ? { include } : {}),
    });
    if (!row) throw new NotFoundException();
    await this.assertRowBranch(user, meta, row as Record<string, unknown>);
    if (resource === "users")
      delete (row as { passwordHash?: string }).passwordHash;
    return redactSecrets(row);
  }

  async create(
    resource: string,
    user: AuthUser,
    body: Record<string, unknown>,
    ip?: string,
  ): Promise<Record<string, unknown>> {
    if (typeof this.prisma.$transaction === "function")
      return this.prisma.$transaction(
        (tx) =>
          new ResourcesService(
            tx as PrismaService,
            new SequenceService(tx as PrismaService),
            new AuditService(tx as PrismaService),
          ).create(resource, user, body, ip),
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ).catch(error => {
        if (isSerializationConflict(error)) throw new ConflictException("Record changed. Reload before retrying.");
        throw error;
      });
    this.assert(user, resource, "create");
    const meta = this.meta(resource);
    const data = this.sanitize(resource, body, true);
    delete data.id;
    if (meta.number && !data[meta.number.field]) {
      data[meta.number.field] = await this.seq.next(
        meta.number.key,
        meta.number.prefix,
      );
    }
    if (meta.branchField && !data[meta.branchField] && user.defaultBranchId) {
      data[meta.branchField] = user.defaultBranchId;
    }
    const allowed = this.allowedBranchIds(user);
    if (meta.branchField && allowed) {
      const bid = data[meta.branchField];
      if (typeof bid !== "string" || !allowed.includes(bid))
        throw new ForbiddenException();
    }
    await assertPeopleLinks(this.prisma, user, data);
    await validateResourceLinks(this.prisma, user, resource, data);
    if (resource === "complaints")
      await assertPeopleLinksInBranch(this.prisma, data, data.branchId);
    if (data.leadId)
      await assertRecordBranch(this.prisma, user, "lead", data.leadId);
    if (data.quotationId)
      await assertRecordBranch(
        this.prisma,
        user,
        "quotation",
        data.quotationId,
      );
    if (resource === "passengers")
      await assertPassengerBranch(this.prisma, user, data.customerId);
    if (resource === "passenger-documents" && data.documentId) {
      const doc = await this.prisma.storedDocument.findUnique({
        where: { id: String(data.documentId) },
      });
      if (!doc) throw new NotFoundException();
      await authorizeStoredDocument(this.prisma, user, doc);
    }
    if (["hotel-physical-rooms", "hotel-bookings"].includes(resource))
      await assertHotelRoomLinks(this.prisma, data);
    if (resource === "follow-ups") await lockFollowUpLeads(this.prisma, [data.leadId]);
    const created = await this.delegate(resource).create({ data });
    if (resource === "follow-ups") await refreshFollowUpLeads(this.prisma, [created.leadId]);
    await this.audit.log({
      userId: user.id,
      action: "CREATE",
      entity: meta.model,
      entityId: String(created.id),
      after: redactSecrets(created),
      ipAddress: ip,
    });
    if (resource === "users")
      delete (created as { passwordHash?: string }).passwordHash;
    return created;
  }

  async update(
    resource: string,
    id: string,
    user: AuthUser,
    body: Record<string, unknown>,
    ip?: string,
  ): Promise<unknown> {
    if (typeof this.prisma.$transaction === "function")
      return this.prisma.$transaction(
        (tx) =>
          new ResourcesService(
            tx as PrismaService,
            new SequenceService(tx as PrismaService),
            new AuditService(tx as PrismaService),
          ).update(resource, id, user, body, ip),
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ).catch(error => {
        if (isSerializationConflict(error)) throw new ConflictException("Record changed. Reload before retrying.");
        throw error;
      });
    this.assert(user, resource, "edit");
    const meta = this.meta(resource);
    const before = await this.delegate(resource).findUnique({ where: { id } });
    if (!before) throw new NotFoundException();
    await this.assertRowBranch(user, meta, before as Record<string, unknown>);
    if (resource === "transport-bookings" && (before as { invoiceId?: string }).invoiceId) throw new ForbiddenException("Posted transport invoice rows cannot be changed through generic editing or deletion");
    if (
      resource === "hotel-bookings" &&
      (await this.prisma.journalEntry.findFirst({
        where: { module: "reservation", sourceId: id, status: "POSTED" },
      }))
    )
      throw new ForbiddenException(
        "Use the reservation workflow for posted bookings",
      );
    const data = this.sanitize(resource, body, false);
    if (resource === "umrah-visas" && before.bookingId && ["bookingId", "passengerId"].some(field => Object.hasOwn(data, field) && data[field] !== before[field]) && (await this.prisma.umrahBooking.findUnique({ where: { id: String(before.bookingId) }, select: { packageSubmissionHash: true } }))?.packageSubmissionHash) throw new ForbiddenException("Package visa identity is fixed by its posted component; update processing status separately");
    if (
      resource === "leads" &&
      Object.hasOwn(data, "branchId") &&
      data.branchId !== before.branchId &&
      !can(user, "lead.assign")
    )
      throw new ForbiddenException(
        "Lead assignment permission is required to change branch",
      );
    if (
      resource === "umrah-groups" &&
      Object.hasOwn(data, "totalSeats") &&
      Number(data.totalSeats) < Number(before.reservedSeats)
    )
      throw new BadRequestException(
        "Capacity cannot be lower than reserved seats",
      );
    await validateResourceLinks(this.prisma, user, resource, data, before);
    if (meta.branchField && Object.hasOwn(data, meta.branchField)) {
      await this.assertRowBranch(user, meta, data);
    }
    delete data.id;
    meta.omitOnWrite?.forEach((k) => delete data[k]);
    delete data.passwordHash;
    await assertPeopleLinks(this.prisma, user, data);
    if (resource === "complaints") {
      await assertPeopleLinksInBranch(
        this.prisma,
        {
          customerId: Object.hasOwn(data, "customerId")
            ? data.customerId
            : before.customerId,
          passengerId: Object.hasOwn(data, "passengerId")
            ? data.passengerId
            : before.passengerId,
        },
        Object.hasOwn(data, "branchId") ? data.branchId : before.branchId,
      );
    }
    if (data.leadId)
      await assertRecordBranch(this.prisma, user, "lead", data.leadId);
    if (data.quotationId)
      await assertRecordBranch(
        this.prisma,
        user,
        "quotation",
        data.quotationId,
      );
    if (resource === "passengers" && Object.hasOwn(data, "customerId"))
      await assertPassengerBranch(this.prisma, user, data.customerId);
    if (resource === "passenger-documents" && data.documentId) {
      const doc = await this.prisma.storedDocument.findUnique({
        where: { id: String(data.documentId) },
      });
      if (!doc) throw new NotFoundException();
      await authorizeStoredDocument(this.prisma, user, doc);
    }
    if (["hotel-physical-rooms", "hotel-bookings"].includes(resource))
      await assertHotelRoomLinks(this.prisma, { ...before, ...data });
    if (resource === "follow-ups") await lockFollowUpLeads(this.prisma, [before.leadId, data.leadId]);
    const updated = await this.delegate(resource).update({
      where: { id },
      data,
    });
    if (resource === "follow-ups") await refreshFollowUpLeads(this.prisma, [before.leadId, updated.leadId]);
    await this.audit.log({
      userId: user.id,
      action: "UPDATE",
      entity: meta.model,
      entityId: id,
      before: redactSecrets(before),
      after: redactSecrets(updated),
      ipAddress: ip,
    });
    if (resource === "users")
      delete (updated as { passwordHash?: string }).passwordHash;
    return redactSecrets(updated);
  }

  async remove(
    resource: string,
    id: string,
    user: AuthUser,
    ip?: string,
  ): Promise<{ ok: boolean }> {
    if (typeof this.prisma.$transaction === "function")
      return this.prisma.$transaction(
        (tx) =>
          new ResourcesService(
            tx as PrismaService,
            new SequenceService(tx as PrismaService),
            new AuditService(tx as PrismaService),
          ).remove(resource, id, user, ip),
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ).catch(error => {
        if (isSerializationConflict(error)) throw new ConflictException("Record changed. Reload before retrying.");
        throw error;
      });
    this.assert(user, resource, "delete");
    const meta = this.meta(resource);
    const before = await this.delegate(resource).findUnique({ where: { id } });
    if (!before) throw new NotFoundException();
    await this.assertRowBranch(user, meta, before as Record<string, unknown>);
    if (resource === "transport-bookings" && (before as { invoiceId?: string }).invoiceId) throw new ForbiddenException("Posted transport invoice rows cannot be changed through generic editing or deletion");
    if (
      resource === "hotel-bookings" &&
      (await this.prisma.journalEntry.findFirst({
        where: { module: "reservation", sourceId: id, status: "POSTED" },
      }))
    )
      throw new ForbiddenException(
        "Use the reservation workflow for posted bookings",
      );
    if (resource === "umrah-visas" && before.bookingId && (await this.prisma.umrahBooking.findUnique({ where: { id: String(before.bookingId) }, select: { packageSubmissionHash: true } }))?.packageSubmissionHash) throw new ForbiddenException("Package visa records cannot be removed from posted components; update processing status instead");
    if (resource === "follow-ups") await lockFollowUpLeads(this.prisma, [before.leadId]);
    await this.delegate(resource).delete({ where: { id } });
    if (resource === "follow-ups") await refreshFollowUpLeads(this.prisma, [before.leadId]);
    await this.audit.log({
      userId: user.id,
      action: "DELETE",
      entity: meta.model,
      entityId: id,
      before: redactSecrets(before),
      ipAddress: ip,
    });
    return { ok: true };
  }

  private sanitize(
    resource: string,
    body: Record<string, unknown>,
    create: boolean,
  ) {
    return parseFields(fieldsFor(resource, true), body, create);
  }

  async bulk(resource: string, user: AuthUser, ids: string[], action: string): Promise<{ ok: boolean; count: number }> {
    if (typeof this.prisma.$transaction === "function")
      return this.prisma.$transaction(tx => new ResourcesService(tx as PrismaService, new SequenceService(tx as PrismaService), new AuditService(tx as PrismaService)).bulk(resource, user, ids, action), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }).catch(error => {
        if (isSerializationConflict(error)) throw new ConflictException("Records changed. Reload before retrying.");
        throw error;
      });
    if (
      !Array.isArray(ids) ||
      !ids.length || ids.length > 100 ||
      ids.some((id) => typeof id !== "string")
    )
      throw new BadRequestException("Invalid record ids");
    ids = [...new Set(ids)];
    if (action !== "delete" && !(action === "archive" && resource === "leads"))
      throw new BadRequestException("Unsupported bulk action");
    if (action === "delete") {
      for (const id of ids) await this.remove(resource, id, user);
    }
    if (action === "archive" && resource === "leads") {
      this.assert(user, resource, "edit");
      const result = await this.prisma.lead.updateMany({
        where: this.branchWhere(user, this.meta(resource), { id: { in: ids } }),
        data: { archivedAt: new Date() },
      });
      await this.audit.log({
        userId: user.id,
        action: "ARCHIVE",
        entity: "Lead",
        after: { count: result.count },
      });
      return { ok: true, count: result.count };
    }
    return { ok: true, count: ids.length };
  }
}
