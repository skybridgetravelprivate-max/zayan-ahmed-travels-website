import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import type { SequenceService } from "../common/sequence.service";
import type { AuditService } from "../common/audit.service";
import type { AuthUser } from "../auth/auth.types";
import type { AccountingService } from "../finance/accounting.service";
import { ReceiptOperations } from "../finance/receipt-operations";
import { assertBaseCurrency } from "../finance/base-currency";
import { money } from "../finance/money";
import { assertBranch, assertPeopleLinks, assertPeopleLinksInBranch } from "../auth/record-scope";
import { readForeignPricing } from "../../../../packages/config/foreign-pricing.cjs";
import { readTicketPricing } from "../../../../packages/config/ticket-pricing.cjs";
import { journalForeignSide } from "../finance/journal-quotation";

/** The same scalar validation is used by single and grouped ticket entry. */
export function prepareTicketIssue(body: Record<string, unknown>) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new BadRequestException("Expected a ticket object");
    }
    const paymentSubmission = { ...body };
    if (body.groupId !== undefined && body.groupId !== null) throw new BadRequestException("Use the group seat reservation workflow; ticket issuance does not allocate inventory");
    const initialPaid = body.paidAmount;
    const ticketNumber = typeof body.ticketNumber === "string" ? body.ticketNumber : undefined;
    if (money(initialPaid ?? 0).isZero()) {
      if (!ticketNumber?.trim()) {
        throw new BadRequestException("Ticket number is required when issuing without an initial payment");
      }
      body = { ...body, ticketNumber: ticketNumber.trim() };
    }
    body = { ...body, paidAmount: 0 };
    delete body.paymentMethod;
    const allowed = new Set("ticketNumber customerId passengerId pnrId airlineId flightNumber sector departureAt arrivalAt fare tax commission discount net cost paidAmount cabin baggage currency exchangeRate agentId branchId supplierId groupId".split(" "));
    if (Object.keys(body).some(key => !allowed.has(key) || (body[key] !== null && !["string", "number"].includes(typeof body[key])))) throw new BadRequestException("Unsupported ticket field");
    for (const [key, value] of Object.entries(body)) {
      if (typeof value === "string" && (value.length > 300 || (key.endsWith("Id") && !/^[A-Za-z0-9_-]{1,80}$/.test(value)))) throw new BadRequestException("Invalid ticket field");
    }
    return { body, paymentSubmission, initialPaid, ticketNumber };
}

/** Existing single-ticket contract, including initial-receipt semantics. */
export async function issueTicket(db: PrismaService, seq: SequenceService, audit: AuditService, accounting: AccountingService, user: AuthUser, raw: Record<string, unknown>, requestKey?: string) {
  const { body, paymentSubmission, initialPaid, ticketNumber } = prepareTicketIssue(raw);
  return new ReceiptOperations(db, seq, audit, accounting).initial(user, paymentSubmission, requestKey, "ticketSaleId", initialPaid, tx => createIssuedTicket(tx, accounting, audit, user, body, ticketNumber));
}

/** Caller owns the transaction: a multi-ticket/package adapter can use the same posting logic. */
export async function createIssuedTicket(tx: Prisma.TransactionClient, accounting: AccountingService, audit: AuditService, user: AuthUser, body: Record<string, unknown>, ticketNumber?: string, context?: { id?: string; date?: Date; sectors?: Prisma.InputJsonValue; foreignPricing?: Prisma.InputJsonValue; ticketPricing?: Prisma.InputJsonValue; entryVoucherId?: string; seatBookingId?: string }) {

      const currencyBasis = await assertBaseCurrency(tx, body);
      assertBranch(user, body.branchId || user.defaultBranchId);
      await assertPeopleLinks(tx, user, body);
      await assertPeopleLinksInBranch(tx, body, body.branchId || user.defaultBranchId);
      const fare = money(body.fare ?? 0);
      const tax = money(body.tax ?? 0);
      const discount = money(body.discount ?? 0);
      const net = money(body.net ?? fare.plus(tax).minus(discount));
      const cost = money(body.cost ?? 0);
      const profit = net.minus(cost);
      const quotation = readForeignPricing(context?.foreignPricing);
      const detailedPricing = readTicketPricing(context?.ticketPricing);
      if (detailedPricing && (!quotation || quotation.buying.amount !== detailedPricing.buying || quotation.selling.amount !== detailedPricing.selling || !cost.equals(quotation.buying.baseAmount) || !net.equals(quotation.selling.baseAmount) || [fare, tax, discount, money(body.commission ?? 0)].some(value => !value.isZero()))) throw new BadRequestException("Detailed ticket pricing does not reconcile with issuance");
      const ticket = await tx.ticketSale.create({
        data: {
          ...body,
          id: context?.id,
          entryVoucherId: context?.entryVoucherId,
          seatBookingId: context?.seatBookingId,
          sectors: context?.sectors,
          foreignPricing: context?.foreignPricing,
          ticketPricing: context?.ticketPricing,
          ...currencyBasis,
          fare,
          tax,
          discount,
          net,
          cost,
          profit,
          paidAmount: 0,
          branchId: (body.branchId as string) || user.defaultBranchId,
          paymentStatus: "UNPAID",
          status: "ISSUED",
        } as never,
      }).catch((error: unknown) => {
        if (ticketNumber && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new ConflictException("This ticket number has already been issued");
        }
        throw error;
      });
      const ar = await accounting.accountByCode("1300", tx);
      const rev = await accounting.accountByCode("4200", tx);
      const cogs = await accounting.accountByCode("5100", tx);
      const ap = await accounting.accountByCode("2100", tx);
      if (!net.isZero()) {
        await accounting.postJournal({
          db: tx,
          date: context?.date ?? new Date(),
          memo: `Ticket ${ticket.ticketNumber ?? ticket.id}`,
          branchId: ticket.branchId,
          userId: user.id,
          kind: "SALE",
          module: "ticket",
          sourceId: ticket.id,
          lines: [
            { accountId: ar.id, debit: net, credit: 0, partyType: "customer", partyId: ticket.customerId ?? undefined, ...(quotation ? { foreignPricing: journalForeignSide(quotation.selling) } : {}) },
            { accountId: rev.id, debit: 0, credit: net, ...(quotation ? { foreignPricing: journalForeignSide(quotation.selling) } : {}) },
          ],
        });
      }
      if (!cost.isZero()) {
        await accounting.postJournal({
          db: tx,
          date: context?.date ?? new Date(),
          memo: `Ticket cost ${ticket.id}`,
          branchId: ticket.branchId,
          userId: user.id,
          kind: "COST",
          module: "ticket",
          sourceId: ticket.id,
          lines: [
            { accountId: cogs.id, debit: cost, credit: 0, ...(quotation ? { foreignPricing: journalForeignSide(quotation.buying) } : {}) },
            { accountId: ap.id, debit: 0, credit: cost, partyType: "supplier", partyId: ticket.supplierId ?? undefined, ...(quotation ? { foreignPricing: journalForeignSide(quotation.buying) } : {}) },
          ],
        });
      }
      await audit.log({ db: tx, userId: user.id, action: "CREATE", entity: "ticketSale", entityId: ticket.id });
      return ticket;
}
