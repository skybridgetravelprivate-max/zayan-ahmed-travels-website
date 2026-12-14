import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import type { PrismaService } from "../common/prisma.service";
import type { SequenceService } from "../common/sequence.service";
import type { AccountingService } from "../finance/accounting.service";
import type { AuditService } from "../common/audit.service";
import type { AuthUser } from "../auth/auth.types";
import { assertBranch, assertPeopleLinksInBranch } from "../auth/record-scope";
import { assertBaseCurrency } from "../finance/base-currency";
import { submissionId } from "../common/submission-id";
import { money } from "../finance/money";
import { invoiceContextInput, writeInvoiceContext } from "../finance/invoice-context";
import { flightLegsInput } from "./flight-legs";
import { readTransportCancellation, validateTransportOriginals } from "./transport-cancellation-proof";
import { foreignPricing } from "../../../../packages/config/foreign-pricing.cjs";

function object(raw: unknown, allowed: string[]) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(k => !allowed.includes(k))) throw new BadRequestException("Invalid transport invoice fields");
  return raw as Record<string, unknown>;
}
function text(raw: unknown, required = false, max = 200) {
  if (raw === undefined && !required) return "";
  if (typeof raw !== "string" || raw.length > max || /[\u0000-\u001f\u007f]/.test(raw) || (required && !raw.trim())) throw new BadRequestException("Complete transport details using plain text");
  return raw.trim();
}
function reference(raw: unknown, required = false) {
  if ((raw === undefined || raw === "") && !required) return undefined;
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(raw)) throw new BadRequestException("Select a valid transport account or reference");
  return raw;
}
function day(raw: unknown) {
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 10) !== raw) throw new BadRequestException("Use valid UTC invoice and trip dates");
  return raw;
}
export function transportInvoiceInput(raw: unknown) {
  const input = object(raw, ["date", "branchId", "notes", "trips", "context"]);
  const date = day(input.date), branchId = reference(input.branchId), notes = text(input.notes, false, 2000);
  if (!Array.isArray(input.trips) || !input.trips.length || input.trips.length > 25) throw new BadRequestException("Use 1–25 transport rows");
  const trips = input.trips.map(raw => {
    const row = object(raw, ["customerId", "supplierId", "vehicleId", "driverId", "pickup", "dropoff", "route", "tripDate", "tripTime", "paxCount", "cost", "sellingPrice", "flights", "foreignPricing"]);
    const flights = flightLegsInput(row.flights);
    if (!["string", "number"].includes(typeof row.cost) || !["string", "number"].includes(typeof row.sellingPrice)) throw new BadRequestException("Enter both final buying and selling amounts for each trip");
    const cost = money(row.cost), sellingPrice = money(row.sellingPrice);
    let quotation: ReturnType<typeof foreignPricing> | undefined;
    if (row.foreignPricing !== undefined) {
      try { quotation = foreignPricing(row.foreignPricing); }
      catch (failure) { throw new BadRequestException(failure instanceof Error ? failure.message : "Invalid transport quotation"); }
      if (!cost.equals(quotation.buying.baseAmount) || !sellingPrice.equals(quotation.selling.baseAmount)) throw new BadRequestException("Trip PKR prices must match the reviewed quotation");
    }
    const customerId = reference(row.customerId, true)!, supplierId = reference(row.supplierId, cost.greaterThan(0));
    const vehicleId = reference(row.vehicleId), driverId = reference(row.driverId);
    const tripDay = day(row.tripDate), tripTime = text(row.tripTime, true);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(tripTime)) throw new BadRequestException("Use a valid UTC trip time");
    if (typeof row.paxCount !== "number" || !Number.isSafeInteger(row.paxCount) || row.paxCount < 1 || row.paxCount > 2147483647) throw new BadRequestException("Use a positive whole passenger count");
    return { customerId, supplierId, vehicleId, driverId, pickup: text(row.pickup, true), dropoff: text(row.dropoff, true), route: text(row.route), tripDate: `${tripDay}T${tripTime}:00.000Z`, tripTime, paxCount: row.paxCount, cost: cost.toFixed(2), sellingPrice: sellingPrice.toFixed(2), ...(quotation ? { foreignPricing: quotation } : {}), ...(flights.length ? { flightItinerary: { version: 1, flights } } : {}) };
  });
  return { date, branchId, notes, trips, context: invoiceContextInput(input.context) };
}
export const transportInvoiceId = (userId: string, key: unknown) => "tri_" + submissionId("transport-invoice", [userId], key).split(":")[1];
const projection = { id: true, invoiceNumber: true, date: true, notes: true, branchId: true, bookings: { orderBy: { id: "asc" as const } } } satisfies Prisma.TransportInvoiceSelect;

export async function postTransportInvoice(db: PrismaService, seq: SequenceService, accounting: AccountingService, audit: AuditService, user: AuthUser, raw: unknown, key: unknown) {
  const input = transportInvoiceInput(raw), id = transportInvoiceId(user.id, key), branchId = input.branchId || user.defaultBranchId;
  if (!branchId) throw new BadRequestException("Select an invoice branch");
  assertBranch(user, branchId);
  const fingerprint = createHash("sha256").update(JSON.stringify({ ...input, branchId })).digest("hex");
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 29))::text`;
    const saved = await tx.transportInvoice.findUnique({ where: { id } });
    const proof = await tx.auditLog.findUnique({ where: { id } });
    if (saved || proof) {
      if (!saved || saved.createdById !== user.id || saved.branchId !== branchId || saved.fingerprint !== fingerprint || proof?.entity !== "transportInvoice" || (proof.after as { fingerprint?: string } | null)?.fingerprint !== fingerprint) throw new ConflictException("Transport invoice submission requires review; do not post again");
      const result = await tx.transportInvoice.findUniqueOrThrow({ where: { id }, select: projection });
      if (result.bookings.length !== input.trips.length) throw new ConflictException("Transport invoice rows require review");
      for (const row of result.bookings) await assertPeopleLinksInBranch(tx, row, branchId);
      return result;
    }
    if (await tx.transportBooking.findFirst({ where: { id: { startsWith: `${id}_` } } }) || await tx.journalEntry.findFirst({ where: { module: "transport", sourceId: { startsWith: `${id}_` } } })) throw new ConflictException("An earlier transport invoice requires review");
    await tx.$queryRaw`SELECT id FROM "Branch" WHERE id = ${branchId} FOR SHARE`;
    const branch = await tx.branch.findUnique({ where: { id: branchId } });
    if (branch?.status !== "ACTIVE") throw new NotFoundException("Transport branch unavailable");
    await assertBaseCurrency(tx, { currency: "PKR" });
    const customerIds = [...new Set(input.trips.map(row => row.customerId))].sort();
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Customer" WHERE id IN (${Prisma.join(customerIds)}) ORDER BY id FOR SHARE`);
    const customers = await tx.customer.findMany({ where: { id: { in: customerIds }, deletedAt: null } });
    if (customers.length !== customerIds.length) throw new NotFoundException("Transport customer unavailable");
    const leadIds = [...new Set(customers.map(c => c.leadId).filter((v): v is string => !!v))].sort();
    if (leadIds.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM "Lead" WHERE id IN (${Prisma.join(leadIds)}) ORDER BY id FOR SHARE`);
    const supplierIds = [...new Set(input.trips.map(row => row.supplierId).filter((v): v is string => !!v))].sort();
    if (supplierIds.length) {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Supplier" WHERE id IN (${Prisma.join(supplierIds)}) ORDER BY id FOR SHARE`);
      if (await tx.supplier.count({ where: { id: { in: supplierIds }, status: "ACTIVE", deletedAt: null } }) !== supplierIds.length) throw new NotFoundException("Transport supplier unavailable");
    }
    await tx.transportInvoice.create({ data: { id, invoiceNumber: await seq.next("transport-invoice", "TRI", tx), date: new Date(input.date), branchId, createdById: user.id, fingerprint, notes: input.notes } });
    await writeInvoiceContext(tx, user, "TRANSPORT", id, branchId, input.context);
    for (const [index, row] of input.trips.entries()) {
      await assertPeopleLinksInBranch(tx, row, branchId);
      let vehicleType: string | undefined, driverName: string | undefined, driverContact: string | undefined;
      if (row.vehicleId) {
        await tx.$queryRaw`SELECT id FROM "Vehicle" WHERE id = ${row.vehicleId} FOR SHARE`;
        const vehicle = await tx.vehicle.findUnique({ where: { id: row.vehicleId } });
        if (!vehicle || vehicle.deletedAt || vehicle.status !== "ACTIVE") throw new NotFoundException("Vehicle unavailable");
        if (row.paxCount > vehicle.capacity) throw new BadRequestException("Passenger count exceeds selected vehicle capacity");
        vehicleType = `${vehicle.type} (${vehicle.plateNumber})`;
      }
      if (row.driverId) {
        await tx.$queryRaw`SELECT id FROM "Driver" WHERE id = ${row.driverId} FOR SHARE`;
        const driver = await tx.driver.findUnique({ where: { id: row.driverId } });
        if (!driver || driver.deletedAt || driver.status !== "ACTIVE") throw new NotFoundException("Driver unavailable");
        driverName = driver.fullName; driverContact = driver.phone || undefined;
      }
      const booking = await tx.transportBooking.create({ data: { ...row, vehicleType, driverName, driverContact, id: `${id}_${String(index).padStart(2, "0")}`, invoiceId: id, bookingNumber: await seq.next("tr-bk", "TRN", tx), branchId, tripDate: new Date(row.tripDate), net: money(row.sellingPrice).minus(row.cost), status: "Reserved" } });
      await tx.transportVoucher.create({ data: { bookingId: booking.id, voucherNo: await seq.next("tr-v", "VCH", tx) } });
      await accounting.postSale({ db: tx, userId: user.id, module: "transport", sourceId: booking.id, amount: row.sellingPrice, ...(row.foreignPricing ? { quotation: row.foreignPricing.selling } : {}), customerId: row.customerId, branchId, date: new Date(input.date), memo: `Transport ${booking.bookingNumber}` });
      await accounting.postCost({ db: tx, userId: user.id, module: "transport", sourceId: booking.id, amount: row.cost, ...(row.foreignPricing ? { quotation: row.foreignPricing.buying } : {}), supplierId: row.supplierId, branchId, date: new Date(input.date), memo: `Transport cost ${booking.bookingNumber}` });
    }
    await audit.log({ db: tx, id, userId: user.id, entity: "transportInvoice", entityId: id, action: "SUBMIT_TRANSPORT_INVOICE", after: { fingerprint } });
    return tx.transportInvoice.findUniqueOrThrow({ where: { id }, select: projection });
  }, { timeout: 30000 });
}

export async function transportInvoiceSubmission(db: PrismaService, user: AuthUser, key: unknown) {
  const id = transportInvoiceId(user.id, key), invoice = await db.transportInvoice.findUnique({ where: { id } });
  if (!invoice || invoice.createdById !== user.id) throw new NotFoundException("Transport invoice is not confirmed");
  assertBranch(user, invoice.branchId);
  return transportInvoiceDetails(db, user, id);
}

async function transportInvoiceDetailsInside(db: PrismaService, user: AuthUser, id: string) {
  const invoice = await db.transportInvoice.findUnique({ where: { id }, select: { ...projection, fingerprint: true, cancellationRecord: { select: { id: true } } } });
  if (!invoice) throw new NotFoundException("Transport invoice unavailable");
  assertBranch(user, invoice.branchId);
  for (const row of invoice.bookings) await assertPeopleLinksInBranch(db, row, invoice.branchId);
  const cancellation = invoice.cancellationRecord || invoice.bookings.some(row => row.status?.toUpperCase() === "CANCELLED") ? await readTransportCancellation(db, invoice) : null;
  if (!cancellation && invoice.bookings.some(row => row.foreignPricing != null)) {
    const originals = await db.journalEntry.findMany({ where: { module: "transport", sourceId: { in: invoice.bookings.map(row => row.id) }, kind: { in: ["SALE", "COST"] } }, include: { lines: { include: { account: true } } }, take: 51 });
    validateTransportOriginals(invoice, originals);
  }
  const { fingerprint, cancellationRecord, ...result } = invoice;
  void fingerprint;
  void cancellationRecord;
  return { ...result, cancellation };
}

export function transportInvoiceDetails(db: PrismaService, user: AuthUser, id: string) {
  if (typeof db.$transaction === "function") return db.$transaction(tx => transportInvoiceDetailsInside(tx as PrismaService, user, id), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  return transportInvoiceDetailsInside(db, user, id);
}
