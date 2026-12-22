import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import type { PrismaService } from "../common/prisma.service";
import type { AccountingService, JournalLineInput } from "../finance/accounting.service";
import type { AuditService } from "../common/audit.service";
import type { AuthUser } from "../auth/auth.types";
import { foreignSettlementDay, foreignSettlementReference } from "../finance/foreign-settlement-input";
import { actionId, actionJournal, financialAuthority, financialDigest, financialObject, financialActionDisplay, readFinancialAction } from "../finance/financial-action-proof";
import { foreignLinePricing } from "../../../../packages/config/foreign-pricing.cjs";
import { cancellationFamilies, partialCancellationSource, type CancellationFamily } from "./partial-invoice-cancellation-source";

export class PartialInvoiceCancellations {
  constructor(private db: PrismaService, private accounting: AccountingService, private audit: AuditService) {}
  private family(kind: string): CancellationFamily { if (!Object.hasOwn(cancellationFamilies, kind)) throw new BadRequestException("Select a supported invoice family"); return kind as CancellationFamily; }
  private review(source: Awaited<ReturnType<typeof partialCancellationSource>>) {
    return financialDigest({ kind: source.kind, id: source.id, branchId: source.branchId, net: source.net, paid: source.paid, latest: source.latest, units: source.units.map(u => u.id).sort(), originals: source.originals.map(actionJournal).sort((a,b) => a.id.localeCompare(b.id)), payout: [...source.payout].sort((a,b) => a.id.localeCompare(b.id)), ...(source.packageVisas.length ? { packageVisas: source.packageVisas } : {}), ...(source.packageOperations.length ? { packageOperations: source.packageOperations } : {}) });
  }
  async preview(user: AuthUser, kind: string, sourceId: string) {
    financialAuthority(user);
    return this.db.$transaction(async tx => {
      const source = await partialCancellationSource(tx, user, this.family(kind), foreignSettlementReference(sourceId));
      return { kind: source.kind, id: source.id, reference: source.reference, branchId: source.branchId, invoicePKR: source.net, collectedBookedPKR: source.paid, waivedPKR: source.waivedPKR, earliestDate: source.latest, reviewToken: this.review(source), payouts: source.payout.map(p => ({ id: p.id, customerId: p.customerId, currency: p.currency, nativeAmount: p.nativeAmount, bookedPKR: p.bookedPKR, receivedPKR: p.receivedPKR })) };
    }, { maxWait: 10000, timeout: 60000 });
  }
  async details(user: AuthUser, id: string) {
    financialAuthority(user);
    return this.db.$transaction(async tx => { const { data } = await readFinancialAction(tx, foreignSettlementReference(id)); if (data.action !== "CANCEL_PARTIAL_INVOICE") throw new ConflictException("Cancellation record unavailable"); return financialActionDisplay(id, data); });
  }
  async submission(user: AuthUser, key: unknown) { return this.details(user, actionId(user, "cancel-partial-invoice", key)); }
  async post(user: AuthUser, kindInput: string, sourceIdInput: string, raw: unknown, key: unknown) {
    financialAuthority(user, true);
    const kind = this.family(kindInput), sourceId = foreignSettlementReference(sourceIdInput), r = financialObject(raw, ["reviewToken", "date", "reason", "method", "reviewed", "supplierCreditReviewed", "lines"]);
    if (r.reviewed !== true || r.supplierCreditReviewed !== true || typeof r.reviewToken !== "string" || !/^[a-f0-9]{64}$/.test(r.reviewToken) || typeof r.reason !== "string" || !r.reason.trim() || r.reason.length > 1000 || r.reason.includes("\0") || !["CASH", "BANK"].includes(String(r.method)) || !Array.isArray(r.lines) || r.lines.length > 100) throw new BadRequestException("Review full cancellation, collected money to return and supplier credit");
    const lines = r.lines.map(value => {
      const l = financialObject(value, ["id", "roe", "fxAccountId"]);
      if (typeof l.roe !== "string") throw new BadRequestException("Enter the agreed refund rate");
      return { id: foreignSettlementReference(l.id), roe: l.roe, fxAccountId: l.fxAccountId ? foreignSettlementReference(l.fxAccountId) : null };
    }).sort((a,b) => a.id.localeCompare(b.id));
    if (new Set(lines.map(l => l.id)).size !== lines.length) throw new BadRequestException("Review each collected allocation once");
    const input = { kind, sourceId, reviewToken: r.reviewToken, date: foreignSettlementDay(r.date), reason: r.reason.trim(), method: String(r.method), lines };
    const id = actionId(user, "cancel-partial-invoice", key), requestHash = financialDigest(input);
    let replay = false;
    try { await this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 44))::text`;
      const existing = await tx.auditLog.findUnique({ where: { id } });
      if (existing) { replay = true; const prior = await readFinancialAction(tx, id); if (prior.record.userId !== user.id || prior.data.requestHash !== requestHash) throw new ConflictException("Cancellation submission changed"); return; }
      const source = await partialCancellationSource(tx, user, kind, sourceId), date = new Date(Math.max(Date.parse(input.date + "T00:00:00Z"), Date.parse(source.latest)));
      if (input.reviewToken !== this.review(source) || lines.length !== source.payout.length) throw new ConflictException("Invoice or receipt evidence changed; refresh the review");
      if (input.date < source.latest.slice(0,10)) throw new BadRequestException("Cancellation cannot precede its invoice or receipt history");
      await tx.$queryRaw`SELECT id FROM "Branch" WHERE id=${source.branchId} FOR SHARE`;
      if ((await tx.branch.findUnique({ where: { id: source.branchId } }))?.status !== "ACTIVE") throw new BadRequestException("Cancellation branch unavailable");
      const cash = await this.accounting.accountByCode(input.method === "BANK" ? "1200" : "1100", tx);
      if (cash.type !== "ASSET") throw new BadRequestException("Invalid refund cash ledger");
      const journals = [], payouts = [];
      const planned: { id: string; kind: string; module: string; sourceId: string; memo: string; lines: JournalLineInput[] }[] = [];
      let total = new Prisma.Decimal(0);
      for (const allocation of source.payout) {
        const reviewed = lines.find(l => l.id === allocation.id);
        if (!reviewed || (allocation.currency === "PKR" && reviewed.roe !== "1")) throw new BadRequestException("Review the correct collected currency and rate");
        let quote: ReturnType<typeof foreignLinePricing>;
        try { quote = foreignLinePricing({ currency: allocation.currency, amount: allocation.nativeAmount, roe: reviewed.roe, action: "MULTIPLY" }); } catch { throw new BadRequestException("Invalid refund rate"); }
        const booked = new Prisma.Decimal(allocation.bookedPKR), actual = new Prisma.Decimal(quote.baseAmount), difference = booked.minus(actual);
        if (actual.lte(0)) throw new BadRequestException("A collected refund must convert to positive cash");
        const fx = reviewed.fxAccountId ? await tx.chartOfAccount.findUnique({ where: { id: reviewed.fxAccountId } }) : null;
        if (difference.isZero() ? !!reviewed.fxAccountId : !fx || fx.type !== (difference.gt(0) ? "REVENUE" : "EXPENSE")) throw new BadRequestException("Select exactly the required exchange difference ledger");
        const posting: JournalLineInput[] = [];
        if (booked.gt(0)) posting.push({ accountId: allocation.accountId, debit: booked, credit: "0", partyType: "customer", partyId: allocation.customerId, ...(allocation.quote ? { foreignPricing: allocation.quote } : {}) });
        posting.push({ accountId: cash.id, debit: "0", credit: actual, foreignPricing: quote });
        if (!difference.isZero()) posting.push({ accountId: fx!.id, debit: difference.lt(0) ? difference.abs() : "0", credit: difference.gt(0) ? difference : "0" });
        const originalSale = source.originals.find(j => j.kind === "SALE" && j.sourceId === allocation.sourceId)!;
        planned.push({ id: randomUUID(), kind: "CUSTOMER_REFUND", module: originalSale.module!, sourceId: allocation.sourceId, memo: `Collected money returned: ${source.reference}`, lines: posting });
        total = total.plus(actual);
        payouts.push({ ...allocation, actualPKR: actual.toFixed(2), refundROE: quote.roe, fxAccountId: reviewed.fxAccountId });
      }
      for (const original of source.originals) {
        planned.push({ id: randomUUID(), kind: "CANCELLATION", module: original.module!, sourceId: original.sourceId!, memo: `Full cancellation ${source.reference}: ${original.entryNumber}`, lines: original.lines.map(l => ({ accountId: l.accountId, debit: l.credit, credit: l.debit, partyType: l.partyType ?? undefined, partyId: l.partyId ?? undefined, ...(l.foreignPricing != null ? { foreignPricing: l.foreignPricing as Prisma.InputJsonValue } : {}) })) });
      }
      const intent = { kind, sourceId, branchId: source.branchId, userId: user.id, date: date.toISOString(), method: input.method, amountPKR: total.toFixed(2), requestHash, units: source.units.map(u => ({ id: u.id, module: u.module, customerId: u.customerId, net: u.net.toFixed(2), paid: u.paid.toFixed(2), cost: u.cost.toFixed(2) })), originals: source.originals.map(actionJournal), payouts, journals: planned.map(j => ({ ...j, lines: j.lines.map(l => ({ accountId: l.accountId, debit: new Prisma.Decimal(l.debit ?? 0).toFixed(2), credit: new Prisma.Decimal(l.credit ?? 0).toFixed(2), partyType: l.partyType ?? null, partyId: l.partyId ?? null, foreignPricing: l.foreignPricing ?? null })) })) };
      await tx.$executeRaw`INSERT INTO "ReviewedInvoiceCancellation" (id,data) VALUES (${id},${JSON.stringify(intent)}::jsonb)`;
      for (const plan of planned) journals.push(actionJournal(await this.accounting.postJournal({ ...plan, db: tx, userId: user.id, branchId: source.branchId, date })));
      const proof = { version: 1 as const, action: "CANCEL_PARTIAL_INVOICE" as const, requestHash, branchId: source.branchId, date: date.toISOString(), reference: source.reference, amountPKR: total.toFixed(2), reason: input.reason, method: input.method, journals, evidence: { kind, sourceId, unitIds: source.units.map(u => u.id).sort(), originalJournals: source.originals.map(actionJournal), invoicePKR: source.net, collectedBookedPKR: source.paid, waivedPKR: source.waivedPKR, payouts } };
      await this.audit.log({ db: tx, id, userId: user.id, action: proof.action, entity: "FinanceAction", entityId: `${kind}:${sourceId}`, after: { ...proof, fingerprint: financialDigest(proof) } });
      if (kind === "invoice") await tx.serviceInvoice.update({ where: { id: sourceId }, data: { status: "CANCELLED" } });
      else if (kind === "ticket") await tx.ticketSale.update({ where: { id: sourceId }, data: { status: "CANCELLED" } });
      else if (kind === "hotel") await tx.hotelBooking.update({ where: { id: sourceId }, data: { status: "CANCELLED", cancelledAt: date, cancelReason: input.reason, balance: "0" } });
      else if (kind === "package") await tx.umrahBooking.update({ where: { id: sourceId }, data: { status: "CANCELLED", workflowStep: "Cancelled", balance: "0" } });
      else await tx.transportBooking.updateMany({ where: { invoiceId: sourceId }, data: { status: "CANCELLED" } });
    }, { maxWait: 10000, timeout: 60000 }); } catch (e) { if (!replay && e instanceof ConflictException) throw new ConflictException({ code: "FINANCIAL_ACTION_NOT_POSTED", message: "The review changed and this request was not posted. Refresh the original evidence." }); throw e; }
    return this.details(user, id);
  }
}
