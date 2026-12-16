import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { AuthUser } from "../auth/auth.types";
import { assertBranch, assertPeopleLinksInBranch } from "../auth/record-scope";
import type { PrismaService } from "../common/prisma.service";
import type { AuditService } from "../common/audit.service";
import type { AccountingService } from "../finance/accounting.service";
import { assertBaseCurrency } from "../finance/base-currency";
import { submissionId } from "../common/submission-id";
import { readTransportCancellation, validateTransportOriginals } from "./transport-cancellation-proof";
import { transportInvoiceDetails } from "./transport-invoices";

export function transportCancellationInput(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !["reason", "reviewed"].includes(key))) throw new BadRequestException("Invalid transport cancellation fields");
  const body = raw as Record<string, unknown>;
  if (body.reviewed !== true || typeof body.reason !== "string" || !body.reason.trim() || body.reason.length > 1000 || body.reason.includes("\u0000")) throw new BadRequestException("Review all trips and provide a cancellation reason");
  return { reason: body.reason.trim() };
}
function authority(user: AuthUser) { if (!user.isSuperAdmin) throw new ForbiddenException("Global finance authority is required to cancel posted transport invoices"); }
const identity = (user: AuthUser, invoiceId: string, key: unknown) => "tc_" + submissionId("transport-cancel", [user.id, invoiceId], key).split(":")[1];

export async function recoverTransportCancellation(db: PrismaService, user: AuthUser, invoiceId: string, key: unknown) {
  authority(user);
  const proof = await db.auditLog.findUnique({ where: { id: identity(user, invoiceId, key) } });
  if (!proof || proof.userId !== user.id || proof.action !== "CANCEL_TRANSPORT_INVOICE" || proof.entity !== "TransportInvoice" || proof.entityId !== invoiceId) throw new NotFoundException("Transport cancellation is not confirmed");
  const result = await transportInvoiceDetails(db, user, invoiceId);
  if (!result.cancellation) throw new ConflictException("Transport cancellation needs accounting review");
  return result;
}

export async function cancelTransportInvoice(db: PrismaService, accounting: AccountingService, audit: AuditService, user: AuthUser, invoiceId: string, raw: unknown, key: unknown) {
  authority(user);
  if (process.env.BUSINESS_WRITES_DISABLED && process.env.BUSINESS_WRITES_DISABLED !== "false") throw new ServiceUnavailableException("Business writes are temporarily disabled");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(invoiceId)) throw new BadRequestException("Invalid transport invoice reference");
  const input = transportCancellationInput(raw), id = identity(user, invoiceId, key), requestHash = createHash("sha256").update(JSON.stringify({ invoiceId, ...input })).digest("hex");
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 34))::text`;
    await tx.$queryRaw`SELECT id FROM "TransportInvoice" WHERE id=${invoiceId} FOR UPDATE`;
    const parent = await tx.transportInvoice.findUnique({ where: { id: invoiceId } });
    if (!parent) throw new NotFoundException("Transport invoice unavailable");
    assertBranch(user, parent.branchId);
    await tx.$queryRaw`SELECT id FROM "TransportBooking" WHERE "invoiceId"=${invoiceId} ORDER BY id LIMIT 26 FOR UPDATE`;
    const bookings = await tx.transportBooking.findMany({ where: { invoiceId }, orderBy: { id: "asc" }, take: 26 });
    if (!bookings.length || bookings.length > 25 || bookings.some(row => row.branchId !== parent.branchId)) throw new ConflictException("Transport invoice rows need review");
    for (const row of bookings) await assertPeopleLinksInBranch(tx, row, parent.branchId);
    const invoice = { ...parent, bookings }, prior = await tx.auditLog.findUnique({ where: { id } });
    const cancellation = await readTransportCancellation(tx, invoice);
    if (prior) {
      if (prior.userId !== user.id || prior.action !== "CANCEL_TRANSPORT_INVOICE" || prior.entityId !== invoiceId || (prior.after as { requestHash?: string } | null)?.requestHash !== requestHash || !cancellation) throw new ConflictException("Cancellation submission changed or needs review");
      return transportInvoiceDetails(tx as PrismaService, user, invoiceId);
    }
    if (cancellation) throw new ConflictException("Invoice is already cancelled; review its saved record");
    await assertBaseCurrency(tx, { currency: "PKR" });
    const issue = await tx.auditLog.findUnique({ where: { id: invoiceId } });
    if (issue?.action !== "SUBMIT_TRANSPORT_INVOICE" || issue.entity !== "transportInvoice" || issue.userId !== parent.createdById || (issue.after as { fingerprint?: string } | null)?.fingerprint !== parent.fingerprint) throw new ConflictException("Transport invoice posting evidence needs review");
    if (bookings.some(row => !["RESERVED", "CONFIRMED"].includes(row.status.toUpperCase()) || !row.paid.isZero() || row.paymentStatus !== "UNPAID") || await tx.receipt.count({ where: { transportBookingId: { in: bookings.map(row => row.id) } } })) throw new BadRequestException("Only wholly unpaid, unstarted transport invoices can be cancelled; review paid or completed trips separately");
    const originals = await tx.journalEntry.findMany({ where: { module: "transport", sourceId: { in: bookings.map(row => row.id) } }, include: { lines: { include: { account: true } } }, orderBy: { id: "asc" }, take: 51 });
    validateTransportOriginals(invoice, originals);
    const now = new Date(), accountingDate = new Date(Math.max(parent.date.getTime(), now.getTime())), offsets: { originalId: string; cancellationId: string }[] = [];
    for (const journal of originals) {
      const offset = await accounting.postJournal({ db: tx, userId: user.id, date: accountingDate, memo: `Cancellation of ${parent.invoiceNumber}: ${journal.entryNumber}`, module: "transport", sourceId: journal.sourceId!, branchId: parent.branchId, kind: "CANCELLATION", lines: journal.lines.map(line => ({ accountId: line.accountId, debit: line.credit, credit: line.debit, partyType: line.partyType || undefined, partyId: line.partyId || undefined, ...(line.foreignPricing != null ? { foreignPricing: line.foreignPricing as Prisma.InputJsonValue } : {}) })) });
      offsets.push({ originalId: journal.id, cancellationId: offset.id });
    }
    await tx.transportBooking.updateMany({ where: { id: { in: bookings.map(row => row.id) } }, data: { status: "CANCELLED" } });
    await audit.log({ db: tx, id, userId: user.id, action: "CANCEL_TRANSPORT_INVOICE", entity: "TransportInvoice", entityId: invoiceId, after: { version: 1, requestHash, originalFingerprint: parent.fingerprint, reason: input.reason, cancelledAt: now.toISOString(), accountingDate: accountingDate.toISOString(), bookingIds: bookings.map(row => row.id).sort(), offsets } });
    return transportInvoiceDetails(tx as PrismaService, user, invoiceId);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 10000, timeout: 30000 });
}
