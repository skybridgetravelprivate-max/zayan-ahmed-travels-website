import { flightLegsInput } from "./flight-legs";
import { ticketRouteDetails } from "../../../../packages/config/ticket-route-details.cjs";
import { foreignPricing } from "../../../../packages/config/foreign-pricing.cjs";
import { ticketPricing } from "../../../../packages/config/ticket-pricing.cjs";
import { lockTicketAllocation } from "./ticket-allocation";
import { invoiceContextInput, writeInvoiceContext } from "../finance/invoice-context";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import type { SequenceService } from "../common/sequence.service";
import type { AuditService } from "../common/audit.service";
import type { AccountingService } from "../finance/accounting.service";
import type { AuthUser } from "../auth/auth.types";
import { assertBranch, branchWhere, assertPeopleLinks, assertPeopleLinksInBranch } from "../auth/record-scope";
import { submissionId } from "../common/submission-id";
import { money } from "../finance/money";
import { createIssuedTicket, prepareTicketIssue } from "./ticket-issuance";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
  return value;
}
export const ticketVoucherId = (userId: string, key: unknown) => "tv_" + submissionId("ticket-voucher", [userId], key).split(":")[1];

export function ticketVoucherInput(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequestException("Expected a ticket voucher");
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some(k => !["date", "branchId", "notes", "tickets", "context", "seatBookingId"].includes(k))) throw new BadRequestException("Unsupported ticket voucher field");
  if (input.seatBookingId !== undefined && (typeof input.seatBookingId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(input.seatBookingId))) throw new BadRequestException("Select a valid confirmed seat allocation");
  if (typeof input.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !Number.isFinite(Date.parse(input.date)) || new Date(input.date).toISOString().slice(0, 10) !== input.date) throw new BadRequestException("Use a valid voucher date");
  if (input.branchId !== undefined && (typeof input.branchId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(input.branchId))) throw new BadRequestException("Select a branch");
  if (input.notes !== undefined && (typeof input.notes !== "string" || input.notes.length > 2000)) throw new BadRequestException("Notes must be at most 2000 characters");
  if (!Array.isArray(input.tickets) || input.tickets.length < 1 || input.tickets.length > 25) throw new BadRequestException("Use between 1 and 25 tickets");
  const tickets = input.tickets.map((raw: unknown) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequestException("Invalid ticket row");
    const { flights: rawFlights, gds, sectorType, foreignPricing: quotation, ticketPricing: rawPricing, ...row } = raw as Record<string, unknown>;
    let pricing: ReturnType<typeof foreignPricing> | undefined;
    if (quotation !== undefined) {
      try { pricing = foreignPricing(quotation); }
      catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "Invalid ticket quotation"); }
      if (row.net === undefined || row.cost === undefined || !money(row.net).equals(pricing.selling.baseAmount) || !money(row.cost).equals(pricing.buying.baseAmount) || (row.currency !== undefined && row.currency !== "PKR") || (row.exchangeRate !== undefined && String(row.exchangeRate) !== "1")) throw new BadRequestException("Ticket final PKR amounts must match its quotation conversion");
      row.currency = "PKR";
    }
    let detailedPricing: ReturnType<typeof ticketPricing> | undefined;
    if (rawPricing !== undefined) {
      try { detailedPricing = ticketPricing(rawPricing); }
      catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "Invalid detailed ticket pricing"); }
      if (!pricing || pricing.buying.amount !== detailedPricing.buying || pricing.selling.amount !== detailedPricing.selling) throw new BadRequestException("Ticket quotation amounts must match its reviewed price adjustments");
      for (const field of ["fare", "tax", "commission", "discount"]) if (!money(row[field] ?? 0).isZero()) throw new BadRequestException("Detailed ticket pricing replaces separate fare, tax, commission and discount inputs");
    }
    let travelDetails: ReturnType<typeof ticketRouteDetails>;
    try { travelDetails = ticketRouteDetails({ gds, sectorType }); }
    catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "Invalid ticket route details"); }
    const flights = flightLegsInput(rawFlights);
    if (!money(row.paidAmount ?? 0).isZero() || row.paymentMethod !== undefined) throw new BadRequestException("Record ticket receipts separately after reviewing the saved voucher");
    if (row.groupId !== undefined) throw new BadRequestException("Group seats require the dedicated inventory allocation workflow");
    if (row.branchId !== undefined) throw new BadRequestException("Use the common voucher branch");
    const prepared = prepareTicketIssue(row);
    if (typeof prepared.body.customerId !== "string") throw new BadRequestException("Select a customer for every ticket");
    if (money(prepared.body.cost ?? 0).greaterThan(0) && typeof prepared.body.supplierId !== "string") throw new BadRequestException("Select a supplier for ticket buying costs");
    const result = { ...prepared.body };
    if (flights.length) {
      const summary = { flightNumber: flights[0].flightNumber, sector: flights.reduce((route, leg, i) => i === 0 ? `${leg.from}-${leg.to}` : route + (leg.from === flights[i - 1].to ? `-${leg.to}` : ` / ${leg.from}-${leg.to}`), ""), departureAt: flights[0].departureAt, arrivalAt: flights[flights.length - 1].arrivalAt };
      for (const [field, value] of Object.entries(summary)) {
        const existing = result[field];
        if (field.endsWith("At") && existing !== undefined && existing !== value && !(field.endsWith("At") && typeof existing === "string" && Number.isFinite(Date.parse(existing)) && new Date(existing).toISOString() === value)) throw new BadRequestException("Ticket summary must match its flight legs");
      }
      for (const [field, value] of Object.entries(summary)) if (result[field] === undefined) result[field] = value;
    }
    for (const field of ["fare", "tax", "discount", "commission", "cost", "net"] as const) if (result[field] !== undefined) result[field] = money(result[field]).toFixed(2);
    return { body: result, flights, ...(travelDetails ? { travelDetails } : {}), ...(pricing ? { foreignPricing: pricing } : {}), ...(detailedPricing ? { ticketPricing: detailedPricing } : {}) };
  });
  if (new Set(tickets.map(t => t.body.ticketNumber)).size !== tickets.length) throw new BadRequestException("Each ticket number must be distinct");
  return { date: input.date, branchId: input.branchId as string | undefined, notes: typeof input.notes === "string" ? input.notes.trim() : "", tickets, context: invoiceContextInput(input.context), ...(input.seatBookingId ? { seatBookingId: input.seatBookingId as string } : {}) };
}

export async function postTicketVoucher(db: PrismaService, seq: SequenceService, accounting: AccountingService, audit: AuditService, user: AuthUser, raw: unknown, key: unknown) {
  const id = ticketVoucherId(user.id, key), input = ticketVoucherInput(raw);
  const branchId = input.branchId || user.defaultBranchId;
  if (!branchId) throw new BadRequestException("Select a voucher branch");
  assertBranch(user, branchId);
  const fingerprint = createHash("sha256").update(JSON.stringify(canonical({ ...input, branchId }))).digest("hex");
  const ids = input.tickets.map((_, i) => `${id}_${i}`);
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 21))::text`;
    const voucher = await tx.entryVoucher.findUnique({ where: { id } });
    const proof = await tx.auditLog.findUnique({ where: { id } });
    const existing = await tx.ticketSale.findMany({ where: { id: { startsWith: `${id}_` } } });
    if (voucher || proof || existing.length) {
      const saved = proof?.after as { fingerprint?: string; ticketIds?: string[] } | null;
      if (!voucher || voucher.kind !== "TICKET" || voucher.createdById !== user.id || voucher.fingerprint !== fingerprint || voucher.branchId !== branchId || existing.some(t => t.entryVoucherId !== id) || proof?.entity !== "ticketVoucher" || saved?.fingerprint !== fingerprint || JSON.stringify(saved.ticketIds) !== JSON.stringify(ids) || existing.length !== ids.length) throw new ConflictException("Voucher submission changed or requires review; do not post again");
      for (const ticket of existing) {
        assertBranch(user, ticket.branchId);
        await assertPeopleLinks(tx, user, ticket);
        await assertPeopleLinksInBranch(tx, ticket, ticket.branchId);
      }
      return { id, voucherNumber: voucher.voucherNumber, date: input.date, notes: input.notes, tickets: ids.map(id => existing.find(t => t.id === id)!) };
    }
    const allocation = input.seatBookingId ? await lockTicketAllocation(tx, user, input.seatBookingId, branchId, input.tickets) : undefined;
    await tx.$queryRaw`SELECT id FROM "Branch" WHERE id = ${branchId} FOR SHARE`;
    const branch = await tx.branch.findUnique({ where: { id: branchId } });
    if (!branch || branch.status !== "ACTIVE") throw new NotFoundException("Voucher branch unavailable");
    const passengerIds = [...new Set(input.tickets.map(r => r.body.passengerId).filter((v): v is string => typeof v === "string"))].sort();
    if (passengerIds.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM "Passenger" WHERE id IN (${Prisma.join(passengerIds)}) ORDER BY id FOR SHARE`);
    const passengers = passengerIds.length ? await tx.passenger.findMany({ where: { id: { in: passengerIds }, deletedAt: null }, select: { customerId: true } }) : [];
    if (passengers.length !== passengerIds.length) throw new NotFoundException("Ticket passenger unavailable");
    const customerIds = [...new Set([...input.tickets.map(r => r.body.customerId as string), ...passengers.map(r => r.customerId).filter((v): v is string => !!v)])].sort();
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Customer" WHERE id IN (${Prisma.join(customerIds)}) ORDER BY id FOR SHARE`);
    const customers = await tx.customer.findMany({ where: { id: { in: customerIds }, deletedAt: null }, select: { leadId: true } });
    if (customers.length !== customerIds.length) throw new NotFoundException("Ticket customer unavailable");
    const leadIds = [...new Set(customers.map(r => r.leadId).filter((v): v is string => !!v))].sort();
    if (leadIds.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM "Lead" WHERE id IN (${Prisma.join(leadIds)}) ORDER BY id FOR SHARE`);
    const supplierIds = [...new Set(input.tickets.map(r => r.body.supplierId).filter((v): v is string => typeof v === "string"))].sort();
    if (supplierIds.length) {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Supplier" WHERE id IN (${Prisma.join(supplierIds)}) ORDER BY id FOR SHARE`);
      const suppliers = await tx.supplier.findMany({ where: { id: { in: supplierIds }, deletedAt: null, status: "ACTIVE" }, select: { id: true } });
      if (suppliers.length !== supplierIds.length) throw new NotFoundException("Ticket supplier unavailable");
    }
    const createdVoucher = await tx.entryVoucher.create({ data: { id, voucherNumber: await seq.next("ticket-voucher", "ZAT-TV", tx), kind: "TICKET", date: new Date(input.date), branchId, createdById: user.id, fingerprint, notes: input.notes } });
    const tickets = [];
    await writeInvoiceContext(tx, user, "TICKET", id, branchId, input.context);
    for (const [i, row] of input.tickets.entries()) tickets.push(await createIssuedTicket(tx, accounting, audit, user, { ...row.body, branchId, ...(allocation ? { groupId: allocation.groupId } : {}) }, String(row.body.ticketNumber), { id: ids[i], entryVoucherId: id, ...(row.foreignPricing ? { foreignPricing: row.foreignPricing } : {}), ...(row.ticketPricing ? { ticketPricing: row.ticketPricing } : {}), ...(allocation ? { seatBookingId: allocation.seatBookingId } : {}), date: new Date(input.date), ...(row.travelDetails ? { sectors: { version: 2, flights: row.flights, ...row.travelDetails } } : row.flights.length ? { sectors: { version: 1, flights: row.flights } } : {}) }));
    await audit.log({ id, db: tx, userId: user.id, action: "SUBMIT_TICKET_VOUCHER", entity: "ticketVoucher", entityId: id, after: { fingerprint, ticketIds: ids, date: input.date, notes: input.notes, branchId } });
    return { id, voucherNumber: createdVoucher.voucherNumber, date: input.date, notes: input.notes, tickets };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 10000, timeout: 30000 });
}

export async function ticketVoucherSubmission(db: PrismaService, user: AuthUser, key: unknown) {
  const id = ticketVoucherId(user.id, key);
  const voucher = await db.entryVoucher.findUnique({ where: { id } });
  if (!voucher || voucher.kind !== "TICKET" || voucher.createdById !== user.id) throw new NotFoundException("Ticket voucher is not confirmed");
  const proof = await db.auditLog.findUnique({ where: { id } });
  const data = proof?.after as { ticketIds?: string[]; branchId?: string; date?: string; notes?: string } | null;
  if (proof?.entity !== "ticketVoucher" || !Array.isArray(data?.ticketIds) || !data.ticketIds.length || data.ticketIds.length > 25) throw new NotFoundException("Ticket voucher is not confirmed");
  assertBranch(user, data.branchId);
  const tickets = await db.ticketSale.findMany({ where: { id: { in: data.ticketIds }, ...branchWhere(user) } });
  if (tickets.length !== data.ticketIds.length) throw new ConflictException("Voucher history needs review");
  for (const ticket of tickets) {
    await assertPeopleLinks(db, user, ticket);
    await assertPeopleLinksInBranch(db, ticket, ticket.branchId);
  }
  return { id, voucherNumber: voucher.voucherNumber, date: data.date, notes: data.notes, tickets: data.ticketIds.map(id => tickets.find(t => t.id === id)!) };
}
