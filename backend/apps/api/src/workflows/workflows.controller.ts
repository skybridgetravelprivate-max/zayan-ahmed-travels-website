import { ForeignTransportRefunds } from "./foreign-transport-refunds";
import { returnRefundedTicketSeats } from "./refunded-ticket-seat-return";
import { postTicketVoucher, ticketVoucherSubmission } from "./ticket-vouchers";
import { ticketGroupItinerary, saveTicketGroupItinerary, recoverTicketGroupItinerary } from "./ticket-group-itinerary";
import { readInvoiceContext } from "../finance/invoice-context";
import { holdTicketSeats, changeTicketSeatBooking, listTicketSeatBookings, recoverTicketSeatBooking, ticketSeatAvailability, ticketSeatBookingDetails } from "./ticket-seat-bookings";
import { postTransportInvoice, transportInvoiceSubmission, transportInvoiceDetails } from "./transport-invoices";
import { cancelTransportInvoice, recoverTransportCancellation } from "./transport-cancellation";
import { refundTransportInvoice, recoverTransportRefund } from "./transport-refunds";
import { issueTicket } from "./ticket-issuance";
import { ReceiptOperations } from "../finance/receipt-operations";
import { assertNoForeignSettledRefund } from "../finance/foreign-settlement-guards";
import { assertBaseCurrency } from "../finance/base-currency";
import { GlobalFinanceGuard } from "../auth/global-finance.guard";
import { createHash } from "node:crypto";
import { money } from "../finance/money";
import { convertLeadToCustomer } from "../crm/convert-lead";
import { convertQuotationToBooking } from "../crm/convert-quotation";
import { BadRequestException, ConflictException, ForbiddenException, Body, Controller, Get, Header, Headers, NotFoundException, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Request } from "express";
import { PrismaService } from "../common/prisma.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { AccountingService } from "../finance/accounting.service";
import { JwtAuthGuard } from "../auth/jwt.guard";
import { PermissionGuard, RequirePermission } from "../auth/permission.guard";
import { AuthUser } from "../auth/auth.types";
import { assertBranch, assertPeopleLinks, assertPeopleLinksInBranch, assertRecordBranch, branchWhere, customerBranchWhere } from "../auth/record-scope";
import { NotifyService } from "../common/notify.service";
import { submissionId } from "../common/submission-id";

const UMRAH_STEPS = [
  "LEAD",
  "QUOTATION",
  "CUSTOMER_CONFIRMATION",
  "ADVANCE_PAYMENT",
  "DOCUMENTS",
  "VISA",
  "FLIGHT",
  "HOTEL",
  "TRANSPORT",
  "FINAL_PAYMENT",
  "VOUCHERS",
  "DEPARTURE",
  "COMPLETED",
];

@Controller("v1/workflows")
@UseGuards(JwtAuthGuard, PermissionGuard)
export class WorkflowsController {
  constructor(
    private prisma: PrismaService,
    private seq: SequenceService,
    private audit: AuditService,
    private accounting: AccountingService,
    private notify: NotifyService,
  ) {}

  @Get("invoice-context/:kind/:sourceId")
  @Header("Cache-Control", "private, no-store")
  async invoiceCommercialContext(@Param("kind") kind: string, @Param("sourceId") sourceId: string, @Req() req: Request & { user: AuthUser }) {
    return readInvoiceContext(this.prisma, req.user, kind, sourceId);
  }

  @Post("ticket-seat-bookings")
  @RequirePermission("ticket.create")
  async holdGroupSeats(@Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return holdTicketSeats(this.prisma, this.seq, this.audit, req.user, body, key);
  }

  @Get("ticket-seat-bookings")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("ticket.view")
  async seatBookingHistory(@Query() query: Record<string, string>, @Req() req: Request & { user: AuthUser }) {
    return listTicketSeatBookings(this.prisma, req.user, query);
  }

  @Get("ticket-seat-bookings/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("ticket.create")
  async seatBookingRecovery(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    return recoverTicketSeatBooking(this.prisma, req.user, key);
  }

  @Get("ticket-seat-bookings/:id")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("ticket.view")
  async seatBookingDetails(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) {
    return ticketSeatBookingDetails(this.prisma, req.user, id);
  }

  @Get("ticket-seat-groups/:id")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("ticket.view")
  async seatAvailability(@Param("id") id: string) { return ticketSeatAvailability(this.prisma, id); }

  @Get("ticket-seat-groups/:id/itinerary")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("ticket.view")
  async groupItinerary(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) { return ticketGroupItinerary(this.prisma, req.user, id); }

  @Post("ticket-seat-groups/:id/itinerary")
  @RequirePermission("ticket.edit")
  async setGroupItinerary(@Param("id") id: string, @Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) { return saveTicketGroupItinerary(this.prisma, this.audit, req.user, id, body, key); }

  @Get("ticket-seat-groups/:id/itinerary/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("ticket.edit")
  async groupItineraryRecovery(@Param("id") id: string, @Param("key") key: string, @Req() req: Request & { user: AuthUser }) { return recoverTicketGroupItinerary(this.prisma, req.user, id, key); }

  @Post("ticket-seat-bookings/:id/confirm")
  @RequirePermission("ticket.edit")
  async confirmGroupSeats(@Param("id") id: string, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return changeTicketSeatBooking(this.prisma, this.audit, req.user, id, "confirm", key);
  }

  @Post("ticket-seat-bookings/:id/release")
  @RequirePermission("ticket.edit")
  async releaseGroupSeats(@Param("id") id: string, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return changeTicketSeatBooking(this.prisma, this.audit, req.user, id, "release", key);
  }

  @Post("ticket-seat-bookings/:id/return-refunded")
  @RequirePermission("ticket.edit")
  async returnRefundedGroupSeats(@Param("id") id: string, @Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return returnRefundedTicketSeats(this.prisma, this.audit, req.user, id, body, key);
  }

  @Post("leads/:id/convert-customer")
  @RequirePermission("lead.edit")
  async convertLead(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) {
    return convertLeadToCustomer(this.prisma, this.seq, this.audit, id, req.user);
  }

  @Post("quotations/:id/convert-booking")
  @RequirePermission("quotation.convert")
  async convertQuote(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) {
    return this.prisma.$transaction(tx => convertQuotationToBooking(tx, this.seq, this.accounting, id, req.user));
  }

  @Post("umrah-bookings/:id/advance")
  @RequirePermission("booking.approve")
  async umrahStep(
    @Param("id") id: string,
    @Body() body: { step?: string },
    @Req() req: Request & { user: AuthUser },
  ) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "UmrahBooking" WHERE id = ${id} FOR UPDATE`;
      const booking = await tx.umrahBooking.findUnique({ where: { id } });
      if (!booking) throw new NotFoundException();
      assertBranch(req.user, booking.branchId);
      if (booking.status === "CANCELLED") throw new BadRequestException("Cancelled bookings cannot change status.");
      const step = body?.step ?? "ADVANCE_PAYMENT";
      if (!UMRAH_STEPS.includes(step)) throw new BadRequestException("Unknown workflow step.");
      let status = booking.status;
      if (step === "CUSTOMER_CONFIRMATION") status = "CONFIRMED";
      if (step === "DEPARTURE") status = "TRAVELING";
      if (step === "COMPLETED") status = "COMPLETED";
      if (["VISA", "FLIGHT", "HOTEL", "TRANSPORT", "DOCUMENTS"].includes(step)) status = "PROCESSING";
      if (step === "VOUCHERS") status = "READY";
      if (booking.workflowStep === step && booking.status === status) return booking;
      const row = await tx.umrahBooking.update({ where: { id }, data: { workflowStep: step, status } });
      await this.audit.log({ db: tx, userId: req.user.id, action: "lifecycle", entity: "UmrahBooking", entityId: id, before: booking, after: row });
      return row;
    });
  }

  @Post("umrah-groups/:id/allocate")
  @RequirePermission("umrah.edit")
  async allocateSeats(@Param("id") id: string, @Body() body: { seats: number }, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    if (typeof body?.seats !== "number" || !Number.isSafeInteger(body.seats) || body.seats <= 0) throw new BadRequestException("Seats must be a positive integer");
    const auditId = submissionId("seat-allocation", [req.user.id, id], key);
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "UmrahGroup" WHERE id = ${id} FOR UPDATE`;
      const g = await tx.umrahGroup.findUnique({ where: { id } });
      if (!g) throw new NotFoundException();
      assertBranch(req.user, g.branchId);
      const prior = await tx.auditLog.findUnique({ where: { id: auditId }, select: { after: true } });
      if (prior) {
        const saved = prior.after;
        if (!saved || typeof saved !== "object" || Array.isArray(saved) || saved.seats !== body.seats) {
          throw new ConflictException("Idempotency key was already used for a different seat count");
        }
        if (!saved.group || typeof saved.group !== "object" || Array.isArray(saved.group)) {
          throw new ConflictException("The earlier seat allocation could not be replayed");
        }
        return saved.group;
      }
      const next = g.reservedSeats + body.seats;
      if (g.reservedSeats < 0 || !Number.isSafeInteger(next) || next > g.totalSeats) throw new BadRequestException("Overselling seats is not allowed");
      const row = await tx.umrahGroup.update({ where: { id }, data: { reservedSeats: next } });
      const group = JSON.parse(JSON.stringify(row)) as Prisma.JsonObject;
      await this.audit.log({ id: auditId, db: tx, userId: req.user.id, action: "ALLOCATE_SEATS", entity: "UmrahGroup", entityId: id, after: { seats: body.seats, reservedSeats: next, group } });
      return row;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  @Post("ticket-vouchers")
  @RequirePermission("ticket.create")
  async ticketVoucher(@Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return postTicketVoucher(this.prisma, this.seq, this.accounting, this.audit, req.user, body, key);
  }

  @Get("ticket-vouchers/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("ticket.create")
  async ticketVoucherRecovery(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    return ticketVoucherSubmission(this.prisma, req.user, key);
  }

  @Post("tickets")
  @RequirePermission("ticket.create")
  async sellTicket(
    @Body() body: Record<string, unknown>,
    @Req() req: Request & { user: AuthUser },
    @Headers("idempotency-key") requestKey?: string,
  ) {
    return issueTicket(this.prisma, this.seq, this.audit, this.accounting, req.user, body, requestKey);
  }

  @Post("tickets/:id/refund")
  @RequirePermission("ticket.refund")
  async refund(
    @Param("id") id: string,
    @Body() body: { refundAmount: string | number; airlineDeduction?: string | number; agencyDeduction?: string | number; otherCharges?: string | number; reason?: string },
    @Req() req: Request & { user: AuthUser },
    @Headers("idempotency-key") requestKey?: string,
  ) {
    const refundId = submissionId("ticket-refund", [req.user.id, id], requestKey).replace(":", "_");
    return this.prisma.$transaction(async (tx) => {
      // Serialize availability checks across processes until commit.
      await tx.$queryRaw`SELECT id FROM "TicketSale" WHERE id = ${id} FOR UPDATE`;
      const ticket = await tx.ticketSale.findUnique({ where: { id }, include: { refunds: true } });
      if (!ticket) throw new BadRequestException("Ticket not found");
      assertBranch(req.user, ticket.branchId);
      await assertPeopleLinks(tx, req.user, ticket);
      if (await tx.packageComponentLink.findUnique({ where: { ticketSaleId: id } })) throw new ConflictException("This ticket is billed through a package; review the package instead");
      await assertBaseCurrency(tx, ticket);
      if (ticket.foreignPricing != null) await assertNoForeignSettledRefund(tx, "ticketSaleId", id);
      if (typeof body?.reason !== "string" || !body.reason.trim() || body.reason.length > 500) throw new BadRequestException("Refund reason is required (maximum 500 characters)");
      const reason = body.reason.trim();
      const refundMoney = (value: unknown, positive = false) => {
        if (typeof value !== "string" && typeof value !== "number") throw new BadRequestException("Refund amounts must be decimal strings or numbers");
        return money(value, positive);
      };
      const gross = refundMoney(body.refundAmount, true);
      const airlineDeduction = refundMoney(body.airlineDeduction ?? 0);
      const agencyDeduction = refundMoney(body.agencyDeduction ?? 0);
      const otherCharges = refundMoney(body.otherCharges ?? 0);
      const netRefund = money(gross.minus(airlineDeduction).minus(agencyDeduction).minus(otherCharges), true);
      // Authorize the current ticket and linked owners before replaying any saved refund.
      // The ticket row lock serializes same-key and different-key submissions across processes.
      const saved = await tx.ticketRefund.findUnique({ where: { id: refundId } });
      if (saved) {
        if (saved.ticketId !== id || !gross.equals(saved.refundAmount) ||
          !airlineDeduction.equals(saved.airlineDeduction) || !agencyDeduction.equals(saved.agencyDeduction) ||
          !otherCharges.equals(saved.otherCharges) || saved.reason !== reason) {
          throw new ConflictException("Refund key was already used for different details");
        }
        return saved;
      }
      if (["CANCELLED", "REISSUED"].includes(ticket.status)) throw new BadRequestException("Cancelled or replaced ticket cannot be refunded; use its current replacement");
      const prior = (ticket.refunds || []).reduce((sum, r) => sum.plus(r.netRefund), new Prisma.Decimal(0));
      const recordedPaid = money(ticket.paidAmount ?? 0);
      const paid = ticket.paymentStatus === "UNPAID" ? new Prisma.Decimal(0) : recordedPaid.isZero() && ticket.paymentStatus === "PAID" ? money(ticket.net) : recordedPaid;
      const refundable = Prisma.Decimal.max(0, Prisma.Decimal.min(paid, ticket.net).minus(prior));
      if (netRefund.greaterThan(refundable)) throw new BadRequestException("Refund cannot exceed refundable amount");
      const journal = await this.accounting.postRefund({
        userId: req.user.id,
        amount: netRefund,
        module: "ticket",
        sourceId: ticket.id,
        customerId: ticket.customerId,
        branchId: ticket.branchId,
        memo: `Ticket refund ${ticket.ticketNumber}`,
        db: tx,
      });
      const refund = await tx.ticketRefund.create({
        data: {
          id: refundId,
          ticketId: id,
          originalFare: ticket.fare,
          refundAmount: gross,
          airlineDeduction,
          agencyDeduction,
          otherCharges,
          netRefund,
          reason,
          approvedById: req.user.id,
          journalId: journal.id,
        },
      });
      await tx.ticketSale.update({
        where: { id },
        data: {
          status: netRefund.greaterThanOrEqualTo(refundable) ? "REFUNDED" : ticket.status,
          paymentStatus: prior.plus(netRefund).greaterThanOrEqualTo(paid) && paid.greaterThan(0) ? "REFUNDED" : ticket.paymentStatus,
        },
      });
      await this.audit.log({ userId: req.user.id, action: "REFUND", entity: "ticketSale", entityId: id, after: refund, db: tx });
      return refund;
    });
  }

  @Post("tickets/:id/reissue")
  @RequirePermission("ticket.reissue")
  async reissue(
    @Param("id") id: string,
    @Body() body: {
      newItinerary?: string;
      airlineChangeFee?: number;
      agencyFee?: number;
      fareDifference?: number;
      reason?: string;
      newTicketNumber?: string;
    },
    @Req() req: Request & { user: AuthUser },
  ) {
    return this.prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "TicketSale" WHERE id = ${id} FOR UPDATE`;
    const original = await tx.ticketSale.findUnique({ where: { id }, include: { refunds: true } });
    if (!original) throw new BadRequestException();
    assertBranch(req.user, original.branchId);
    await assertPeopleLinks(tx, req.user, original);
    if (await tx.packageComponentLink.findUnique({ where: { ticketSaleId: id } })) throw new ConflictException("This ticket is billed through a package; review the package instead");
    await assertBaseCurrency(tx, original);
    if (original.foreignPricing != null) await assertNoForeignSettledRefund(tx, "ticketSaleId", id);
    if (["REISSUED", "REFUNDED", "CANCELLED"].includes(original.status)) throw new ConflictException("Ticket cannot be reissued in its current state");
    const fees = [body.airlineChangeFee ?? 0, body.agencyFee ?? 0, body.fareDifference ?? 0];
    if (!fees.every(value => typeof value === "number" && Number.isFinite(value) && value >= 0 && new Prisma.Decimal(value).decimalPlaces() <= 2)) throw new BadRequestException("Fees must be nonnegative amounts with at most two decimal places");
    if (original.refunds?.length) throw new ConflictException("Refunded ticket requires accounting review before reissue");
    for (const field of ["newItinerary", "newTicketNumber", "reason"] as const) {
      if (body[field] !== undefined && (typeof body[field] !== "string" || body[field]!.length > 500)) throw new BadRequestException("Invalid reissue field");
    }
    const extra = fees.reduce((sum, fee) => sum.plus(fee), new Prisma.Decimal(0));
    const net = new Prisma.Decimal(original.net).plus(extra);
    const paid = new Prisma.Decimal(original.paidAmount ?? 0);
    if (paid.isNegative() || paid.greaterThan(net) || (original.paymentStatus === "PAID" && !paid.equals(original.net))) {
      throw new ConflictException("Ticket payment totals require accounting review before reissue");
    }
    const newTicket = await tx.ticketSale.create({
      data: {
        customerId: original.customerId,
        passengerId: original.passengerId,
        airlineId: original.airlineId,
        branchId: original.branchId,
        agentId: original.agentId,
        ticketNumber: body.newTicketNumber,
        sector: body.newItinerary?.trim() || original.sector,
        supplierId: original.supplierId,
        pnrId: original.pnrId,
        flightNumber: original.flightNumber,
        departureAt: original.departureAt,
        arrivalAt: original.arrivalAt,
        cabin: original.cabin,
        baggage: original.baggage,
        sectors: original.sectors ?? undefined,
        groupId: original.groupId,
        seatBookingId: original.seatBookingId,
        exchangeRate: original.exchangeRate,
        discount: original.discount,
        commission: original.commission,
        fare: new Prisma.Decimal(original.fare).plus(body.fareDifference ?? 0),
        tax: original.tax,
        net,
        paidAmount: paid,
        cost: original.cost,
        profit: new Prisma.Decimal(original.profit).plus(extra),
        currency: original.currency,
        status: "ISSUED",
        paymentStatus: paid.greaterThanOrEqualTo(net) && net.greaterThan(0) ? "PAID" : paid.greaterThan(0) ? "PARTIAL" : "UNPAID",
      },
    });
    let journalId: string | undefined;
    if (extra.greaterThan(0)) {
      const ar = await this.accounting.accountByCode("1300", tx);
      const rev = await this.accounting.accountByCode("4200", tx);
      const journal = await this.accounting.postJournal({
        db: tx,
        date: new Date(),
        memo: `Ticket reissue ${original.ticketNumber}`,
        kind: "REISSUE",
        module: "ticket",
        sourceId: newTicket.id,
        branchId: original.branchId,
        userId: req.user.id,
        lines: [
          { accountId: ar.id, debit: extra, credit: 0, partyType: "customer", partyId: original.customerId ?? undefined },
          { accountId: rev.id, debit: 0, credit: extra },
        ],
      });
      journalId = journal.id;
    }
    const row = await tx.ticketReissue.create({
      data: {
        journalId,
        originalTicketId: original.id,
        newTicketId: newTicket.id,
        oldItinerary: original.sector,
        newItinerary: body.newItinerary,
        airlineChangeFee: body.airlineChangeFee ?? 0,
        agencyFee: body.agencyFee ?? 0,
        fareDifference: body.fareDifference ?? 0,
        totalAdditional: extra,
        reason: body.reason,
      },
    });
    await tx.ticketSale.update({ where: { id: original.id }, data: { status: "REISSUED" } });
    await this.audit.log({ db: tx, userId: req.user.id, action: "REISSUE", entity: "ticketSale", entityId: id, after: { reissueId: row.id, newTicketId: newTicket.id } });
    return { reissue: row, newTicket };
    });
  }

  @Post("hotel-inventory/allocate")
  @RequirePermission("hotel.inventory")
  async allocateInventory(
    @Body() body: { roomTypeId: string; date: string; rooms: number; kind?: "UMRAH_SALE" | "LOCAL_SALE" | "PRIVATE" | "OUTSOURCE" },
  ) {
    const date = new Date(body.date);
    date.setHours(0, 0, 0, 0);
    const kind = body.kind ?? "UMRAH_SALE";
    return this.prisma.$transaction(async (tx) => {
      const room = await tx.hotelRoomType.findUnique({ where: { id: body.roomTypeId } });
      if (!room) throw new BadRequestException("Room type not found");
      let day = await tx.hotelInventoryDay.findUnique({
        where: { roomTypeId_date_kind: { roomTypeId: body.roomTypeId, date, kind } },
      });
      if (!day) {
        day = await tx.hotelInventoryDay.create({
          data: { roomTypeId: body.roomTypeId, date, kind, total: room.totalInventory, booked: 0, blocked: 0 },
        });
      }
      const available = day.total - day.booked - day.blocked;
      if (body.rooms > available) throw new BadRequestException("Insufficient hotel inventory");
      const booked = day.booked + body.rooms;
      const remaining = day.total - booked - day.blocked;
      return tx.hotelInventoryDay.update({
        where: { id: day.id },
        data: {
          booked,
          status: remaining <= 0 ? "SOLD_OUT" : booked > 0 ? "RESERVED" : "AVAILABLE",
        },
      });
    });
  }

  @Get("hotel-inventory/calendar")
  @RequirePermission("hotel.inventory")
  async calendar(@Query() q: { hotelId: string; from: string; to: string }) {
    const rooms = await this.prisma.hotelRoomType.findMany({
      where: { hotelId: q.hotelId },
      include: {
        days: { where: { date: { gte: new Date(q.from), lte: new Date(q.to) } } },
      },
    });
    return rooms;
  }

  @Post("payroll/run")
  @UseGuards(GlobalFinanceGuard)
  @RequirePermission("hr.create")
  async payroll(@Body() body: { period: string }, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    if (!req.user.isSuperAdmin) throw new ForbiddenException("Payroll requires Super Admin access");
    if (!body || typeof body.period !== "string" || !body.period.trim() || body.period.length > 40 || Object.keys(body).some(k => k !== "period")) throw new BadRequestException("Provide a payroll period of at most 40 characters");
    const period = body.period.trim();
    const id = submissionId("payroll", [req.user.id], key);
    const fingerprint = createHash("sha256").update(JSON.stringify({ period })).digest("hex");
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 4))::text`;
      const existing = await tx.payrollRun.findUnique({ where: { id }, include: { slips: true } });
      if (existing) {
        const proof = await tx.auditLog.findFirst({ where: { entity: "PayrollRun", entityId: id, action: "PAYROLL_SUBMITTED" } });
        if (proof?.after !== fingerprint || existing.period !== period) throw new ConflictException("Payroll key belongs to a different submission");
        const { slips, ...run } = existing;
        return { run, slips };
      }
      const employees = await tx.employee.findMany({ where: { status: "ACTIVE" }, orderBy: { id: "asc" } });
      const created = await tx.payrollRun.create({ data: { id, period, status: "DRAFT" } });
      const slips = [];
      for (const e of employees) {
        const slipNo = await this.seq.next("sal", "ZAT-SAL", tx);
        const salary = money(e.basicSalary);
        slips.push(await tx.salarySlip.create({ data: { slipNo, payrollId: created.id, employeeId: e.id, basic: salary, net: salary } }));
      }
      const run = await tx.payrollRun.update({ where: { id }, data: { status: "POSTED" } });
      await this.audit.log({ userId: req.user.id, action: "PAYROLL_SUBMITTED", entity: "PayrollRun", entityId: id, after: fingerprint, db: tx });
      return { run, slips };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30000 });
  }

  @Post("star")
  @RequirePermission("star.create")
  async createStar(
    @Body() body: {
      paid?: number;
      paymentMethod?: string;
      customerId?: string;
      supplierId?: string;
      groupName?: string;
      status?: string;
      autoAllocate?: boolean;
      rooms?: Array<{
        hotelId: string; roomType: string; roomNo?: string; qty?: number;
        checkIn: string; checkOut: string; mealPlan?: string; cost?: number; sale?: number;
        passengerIds?: string[];
      }>;
    },
    @Req() req: Request & { user: AuthUser },
    @Headers("idempotency-key") requestKey?: string,
  ) {
    const result = await new ReceiptOperations(this.prisma, this.seq, this.audit, this.accounting).initial(req.user, { ...body }, requestKey, "starBookingId", body.paid, async tx => {
    assertBranch(req.user, req.user.defaultBranchId);
    await assertPeopleLinks(tx, req.user, body);
    for (const room of body.rooms || []) await assertPeopleLinks(tx, req.user, room);
    const rooms = (body.rooms || []).map((rm, i) => ({
      ...rm,
      roomNo: rm.roomNo || (body.autoAllocate === false ? undefined : `${String(rm.hotelId).slice(-4)}-${i + 1}`),
    }));
    if (!rooms.length) throw new BadRequestException("Add at least one hotel room");
    for (const rm of rooms) {
      if (new Date(rm.checkOut) <= new Date(rm.checkIn)) throw new BadRequestException("Check-out must be after check-in");
      await this.assertStarRoomFree({
        hotelId: rm.hotelId,
        roomNo: rm.roomNo,
        checkIn: new Date(rm.checkIn),
        checkOut: new Date(rm.checkOut),
      });
    }
    const quantity = (value?: number) => {
      const n = value ?? 1;
      if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647) throw new BadRequestException("Use a positive whole-number room quantity");
      return n;
    };
    const cost = money(rooms.reduce((s, r) => s.plus(money(r.cost ?? 0).mul(quantity(r.qty))), new Prisma.Decimal(0)));
    const sellingPrice = money(rooms.reduce((s, r) => s.plus(money(r.sale ?? 0).mul(quantity(r.qty))), new Prisma.Decimal(0)));
    const bookingNumber = await this.seq.next("str", "STR", tx);
    const rec = await tx.starBooking.create({
      data: {
        bookingNumber,
        customerId: body.customerId,
        supplierId: body.supplierId,
        groupName: body.groupName,
        status: body.status || "Tentative Request",
        autoAllocate: body.autoAllocate !== false,
        cost,
        sellingPrice,
        profit: sellingPrice.minus(cost),
        branchId: req.user.defaultBranchId,
        rooms: {
          create: rooms.map((rm) => ({
            hotelId: rm.hotelId,
            roomType: rm.roomType,
            roomNo: rm.roomNo,
            qty: quantity(rm.qty),
            checkIn: new Date(rm.checkIn),
            checkOut: new Date(rm.checkOut),
            mealPlan: rm.mealPlan,
            cost: rm.cost || 0,
            sale: rm.sale || 0,
            pax: { create: (rm.passengerIds || []).map((passengerId) => ({ passengerId })) },
          })),
        },
      },
      include: { rooms: { include: { pax: true } } },
    });
    await this.accounting.postSale({ db: tx,
      userId: req.user.id,
      module: "star",
      sourceId: rec.id,
      amount: sellingPrice,
      customerId: rec.customerId,
      branchId: rec.branchId,
      memo: `STAR ${rec.bookingNumber}`,
    });
    await this.accounting.postCost({ db: tx,
      userId: req.user.id,
      module: "star",
      sourceId: rec.id,
      amount: cost,
      supplierId: rec.supplierId,
      branchId: rec.branchId,
      memo: `STAR cost ${rec.bookingNumber}`,
    });
    await this.audit.log({ db: tx, userId: req.user.id, action: "CREATE", entity: "starBooking", entityId: rec.id, after: rec });
    return rec;
    });
    return this.prisma.starBooking.findUniqueOrThrow({ where: { id: result.id }, include: { rooms: { include: { pax: true } } } });
  }

  @Get("star")
  @RequirePermission("star.view")
  async listStar(@Query() q: { q?: string; status?: string }, @Req() req: Request & { user: AuthUser }) {
    return this.prisma.starBooking.findMany({
      where: {
        ...branchWhere(req.user),
        ...(q.status ? { status: q.status } : {}),
        ...(q.q
          ? {
              OR: [
                { bookingNumber: { contains: q.q, mode: "insensitive" } },
                { groupName: { contains: q.q, mode: "insensitive" } },
                { groupCode: { contains: q.q, mode: "insensitive" } },
                { confirmationNo: { contains: q.q, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      include: { customer: true, supplier: true, rooms: { include: { hotel: true, pax: true } } },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
  }

  @Get("star/intimation")
  @RequirePermission("star.view")
  async starIntimation(@Query() q: { from?: string; to?: string }, @Req() req: Request & { user: AuthUser }) {
    return this.prisma.starBooking.findMany({
      where: {
        ...branchWhere(req.user),
        status: { notIn: ["Cancelled", "Expired"] },
        ...(q.from || q.to ? { rooms: { some: { checkIn: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? new Date(q.to) : undefined } } } } : {}),
      },
      include: { customer: true, rooms: { include: { hotel: true, pax: true } } },
      orderBy: { createdAt: "desc" },
    });
  }

  @Get("star/:id")
  @RequirePermission("star.view")
  async getStar(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) {
    const rec = await this.prisma.starBooking.findUnique({
      where: { id },
      include: { customer: true, supplier: true, rooms: { include: { hotel: true, pax: { include: { passenger: true } } } } },
    });
    if (!rec) throw new NotFoundException("STAR booking not found");
    assertBranch(req.user, rec.branchId);
    await assertPeopleLinks(this.prisma, req.user, rec);
    return rec;
  }

  @Post("star/:id/allocate")
  @RequirePermission("star.allocate")
  async allocateStar(
    @Param("id") id: string,
    @Body() body: { rooms?: Array<{ id: string; roomNo?: string; passengerIds?: string[]; status?: string }> },
    @Req() req: Request & { user: AuthUser },
  ) {
    const booking = await this.prisma.starBooking.findUnique({
      where: { id },
      include: { rooms: true },
    });
    if (!booking) throw new NotFoundException("STAR booking not found");
    assertBranch(req.user, booking.branchId);
    for (const room of body.rooms || []) await assertPeopleLinks(this.prisma, req.user, room);
    const updates = body.rooms || [];
    for (const rm of updates) {
      const current = booking.rooms.find((r) => r.id === rm.id);
      if (!current) throw new BadRequestException("Room does not belong to this STAR booking");
      await this.assertStarRoomFree({
        hotelId: current.hotelId,
        roomNo: rm.roomNo ?? current.roomNo,
        checkIn: current.checkIn,
        checkOut: current.checkOut,
        excludeBookingId: id,
        excludeRoomId: rm.id,
      });
    }
    const rec = await this.prisma.$transaction(async (tx) => {
      for (const rm of updates) {
        await tx.starBookingRoomPax.deleteMany({ where: { roomId: rm.id } });
        await tx.starBookingRoom.update({
          where: { id: rm.id },
          data: {
            roomNo: rm.roomNo,
            status: rm.status || "ALLOCATED",
            pax: { create: (rm.passengerIds || []).map((passengerId) => ({ passengerId })) },
          },
        });
      }
      return tx.starBooking.findUnique({
        where: { id },
        include: { rooms: { include: { hotel: true, pax: true } } },
      });
    });
    await this.audit.log({ userId: req.user.id, action: "ALLOCATE", entity: "starBooking", entityId: id, after: rec });
    return rec;
  }

  @Post("transport-invoices")
  @RequirePermission("transport.create")
  transportInvoice(@Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return postTransportInvoice(this.prisma, this.seq, this.accounting, this.audit, req.user, body, key);
  }

  @Get("transport-invoices/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("transport.create")
  transportInvoiceRecovery(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    return transportInvoiceSubmission(this.prisma, req.user, key);
  }

  @Get("transport-invoices")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("transport.view")
  transportInvoiceList(@Query("page") rawPage: string | undefined, @Req() req: Request & { user: AuthUser }) {
    const page = Number(rawPage || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new BadRequestException("Use a positive invoice page");
    return this.prisma.transportInvoice.findMany({ where: branchWhere(req.user), orderBy: [{ date: "desc" }, { id: "desc" }], take: 50, skip: (page - 1) * 50, select: { id: true, invoiceNumber: true, date: true, _count: { select: { bookings: true } } } });
  }

  @Get("transport-invoices/:id")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("transport.view")
  transportInvoiceGet(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) {
    return transportInvoiceDetails(this.prisma, req.user, id);
  }

  @Post("transport-invoices/:id/cancel")
  @UseGuards(GlobalFinanceGuard)
  @RequirePermission("account.reverse")
  transportInvoiceCancel(@Param("id") id: string, @Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return cancelTransportInvoice(this.prisma, this.accounting, this.audit, req.user, id, body, key);
  }

  @Get("transport-invoices/:id/foreign-refund-preview")
  @Header("Cache-Control", "private, no-store")
  @UseGuards(GlobalFinanceGuard)
  @RequirePermission("account.reverse")
  foreignTransportRefundPreview(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) {
    return new ForeignTransportRefunds(this.prisma, this.accounting, this.audit).preview(req.user, id);
  }

  @Post("transport-invoices/:id/cancel-and-refund-foreign")
  @UseGuards(GlobalFinanceGuard)
  @RequirePermission("account.reverse")
  foreignTransportRefundPost(@Param("id") id: string, @Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return new ForeignTransportRefunds(this.prisma, this.accounting, this.audit).post(req.user, id, body, key);
  }

  @Get("transport-invoices/:id/foreign-refund/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @UseGuards(GlobalFinanceGuard)
  @RequirePermission("account.reverse")
  foreignTransportRefundRecovery(@Param("id") id: string, @Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    return new ForeignTransportRefunds(this.prisma, this.accounting, this.audit).recover(req.user, id, key);
  }

  @Post("transport-invoices/:id/cancel-and-refund")
  @UseGuards(GlobalFinanceGuard)
  @RequirePermission("account.reverse")
  transportInvoiceRefund(@Param("id") id: string, @Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return refundTransportInvoice(this.prisma,this.accounting,this.audit,req.user,id,body,key);
  }

  @Get("transport-invoices/:id/refund-cancellation/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @UseGuards(GlobalFinanceGuard)
  @RequirePermission("account.reverse")
  transportInvoiceRefundRecovery(@Param("id") id: string, @Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    return recoverTransportRefund(this.prisma,req.user,id,key);
  }

  @Get("transport-invoices/:id/cancellation/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @UseGuards(GlobalFinanceGuard)
  @RequirePermission("account.reverse")
  transportInvoiceCancellationRecovery(@Param("id") id: string, @Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    return recoverTransportCancellation(this.prisma, req.user, id, key);
  }

  @Post("transport")
  @RequirePermission("transport.create")
  async sellTransport(
    @Body() body: Record<string, unknown>,
    @Req() req: Request & { user: AuthUser },
    @Headers("idempotency-key") requestKey?: string,
  ) {
    const paymentSubmission = { ...body };
    const initialPaid = body.paid;
    body = { ...body, paid: 0 };
    delete body.paymentMethod;
    const result = await new ReceiptOperations(this.prisma, this.seq, this.audit, this.accounting).initial(req.user, paymentSubmission, requestKey, "transportBookingId", initialPaid, async tx => {
      assertBranch(req.user, body.branchId || req.user.defaultBranchId);
      await assertPeopleLinks(tx, req.user, body);
      await assertPeopleLinksInBranch(tx, body, body.branchId || req.user.defaultBranchId);
      for (const [field, model] of [["umrahBookingId", "umrahBooking"], ["hotelBookingId", "hotelBooking"]] as const) if (body[field]) await assertRecordBranch(tx, req.user, model, body[field]);
      const paxCount = Number(body.paxCount ?? 1);
      if (!Number.isSafeInteger(paxCount) || paxCount < 1 || paxCount > 2147483647) throw new BadRequestException("Passenger count must be a positive whole number");
      const cost = money(body.cost ?? 0);
      const sellingPrice = money(body.sellingPrice ?? 0);
      const paid = money(body.paid ?? 0);
      if (paid.greaterThan(sellingPrice)) throw new BadRequestException("Paid amount exceeds selling total");
      const tripDate = body.tripDate ? new Date(String(body.tripDate)) : new Date();
      const bookingNumber = String(body.bookingNumber || (await this.seq.next("tr-bk", "TRN", tx)));
      const rec = await tx.transportBooking.create({
        data: {
          bookingNumber,
          customerId: (body.customerId as string) || null,
          passengerId: (body.passengerId as string) || null,
          vehicleId: (body.vehicleId as string) || null,
          driverId: (body.driverId as string) || null,
          vehicleType: (body.vehicleType as string) || null,
          driverName: (body.driverName as string) || null,
          driverContact: (body.driverContact as string) || null,
          pickup: (body.pickup as string) || null,
          dropoff: (body.dropoff as string) || null,
          route: (body.route as string) || null,
          tripDate,
          tripTime: (body.tripTime as string) || null,
          paxCount,
          cost,
          sellingPrice,
          net: sellingPrice.minus(cost),
          paid,
          paymentStatus: paid.greaterThanOrEqualTo(sellingPrice) && sellingPrice.greaterThan(0) ? "PAID" : paid.greaterThan(0) ? "PARTIAL" : "UNPAID",
          umrahBookingId: (body.umrahBookingId as string) || null,
          hotelBookingId: (body.hotelBookingId as string) || null,
          branchId: (body.branchId as string) || req.user.defaultBranchId,
          status: String(body.status || "Reserved"),
        },
      });
      const voucherNo = await this.seq.next("tr-v", "VCH", tx);
      await tx.transportVoucher.create({ data: { voucherNo, bookingId: rec.id } });
      await this.accounting.postSale({
        db: tx,
        userId: req.user.id,
        module: "transport",
        sourceId: rec.id,
        amount: sellingPrice,
        customerId: rec.customerId,
        branchId: rec.branchId,
        date: tripDate,
        memo: `Transport ${rec.bookingNumber}`,
      });
      await this.accounting.postCost({
        db: tx,
        userId: req.user.id,
        module: "transport",
        sourceId: rec.id,
        amount: cost,
        branchId: rec.branchId,
        date: tripDate,
        memo: `Transport cost ${rec.bookingNumber}`,
      });
      await this.audit.log({ db: tx, userId: req.user.id, action: "CREATE", entity: "transportBooking", entityId: rec.id, after: rec });
      return rec;
    });
    return result;
  }

  @Get("transport/intimation")
  @RequirePermission("transport.view")
  async transportIntimation(@Query() q: { from?: string; to?: string; supplierId?: string }, @Req() req: Request & { user: AuthUser }) {
    const from = q.from ? new Date(q.from) : undefined;
    const to = q.to ? new Date(q.to) : undefined;
    return this.prisma.transportBooking.findMany({
      where: {
        ...branchWhere(req.user),
        status: { not: "Cancelled" },
        ...(from || to ? { tripDate: { gte: from, lte: to } } : {}),
      },
      include: { customer: true, vehicle: true, driver: true, umrahBooking: true, hotelBooking: true },
      orderBy: { tripDate: "asc" },
    });
  }

  @Post("passengers/expiry-alerts")
  @RequirePermission("passenger.view")
  async expiryAlerts(@Req() req: Request & { user: AuthUser }) {
    const soon = new Date();
    soon.setDate(soon.getDate() + 90);
    const pax = await this.prisma.passenger.findMany({
      where: { ...(req.user.isSuperAdmin ? {} : { customer: customerBranchWhere(req.user) }), passportExpiryDate: { lte: soon, gte: new Date() } },
    });
    for (const p of pax) {
      await this.notify.send(req.user.id, "Passport expiry", `${p.fullName} passport expires ${p.passportExpiryDate?.toISOString().slice(0, 10)}`, "ALERT", {
        passengerId: p.id,
      });
    }
    return { count: pax.length };
  }

  private async assertStarRoomFree(opts: {
    hotelId: string;
    roomNo?: string | null;
    checkIn: Date;
    checkOut: Date;
    excludeBookingId?: string;
    excludeRoomId?: string;
  }) {
    const roomNo = String(opts.roomNo || "").trim();
    if (!roomNo) return;
    const starClash = await this.prisma.starBookingRoom.findFirst({
      where: {
        hotelId: opts.hotelId,
        roomNo,
        id: opts.excludeRoomId ? { not: opts.excludeRoomId } : undefined,
        bookingId: opts.excludeBookingId ? { not: opts.excludeBookingId } : undefined,
        booking: { status: { notIn: ["Cancelled", "Expired"] } },
        checkIn: { lt: opts.checkOut },
        checkOut: { gt: opts.checkIn },
      },
    });
    if (starClash) throw new BadRequestException(`Room ${roomNo} is already allocated on another STAR booking`);
    const stayClash = await this.prisma.hotelStayRoom.findFirst({
      where: {
        roomNumber: roomNo,
        status: { notIn: ["CANCELLED"] },
        segment: {
          hotelId: opts.hotelId,
          checkIn: { lt: opts.checkOut },
          checkOut: { gt: opts.checkIn },
          booking: { cancelledAt: null },
        },
      },
    });
    if (stayClash) throw new BadRequestException(`Room ${roomNo} is already occupied on a Reservation stay`);
  }
}
