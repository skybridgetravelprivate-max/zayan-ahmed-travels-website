import { ConflictException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { AuthUser } from "../auth/auth.types";
import { assertCan } from "../auth/auth.types";
import { assertBranch, assertPeopleLinks, assertPeopleLinksInBranch } from "../auth/record-scope";
import type { PrismaService } from "../common/prisma.service";
import type { SequenceService } from "../common/sequence.service";
import type { AuditService } from "../common/audit.service";
import { submissionId } from "../common/submission-id";
import { GL, type AccountingService } from "../finance/accounting.service";
import { assertBaseCurrency } from "../finance/base-currency";
import { money } from "../finance/money";
import { packageVoucherInput } from "./package-voucher-input";
import { writeInvoiceContext } from "../finance/invoice-context";
import { postPackageQuotationJournals } from "./package-quotation-journals";
import { storedPackageFinancials } from "./stored-package-voucher";

const identity = (user: AuthUser, key: unknown) => submissionId("package-voucher", [user.id], key).replace(":", "_");
const selection = { id: true, bookingNumber: true, customerId: true, branchId: true, net: true, cost: true, profit: true, paid: true, balance: true, packageComponents: true } as const;
function checkedPackage<T extends { packageComponents: Prisma.JsonValue; net: Prisma.Decimal; cost: Prisma.Decimal }>(row: T): T {
  const snapshot = storedPackageFinancials(row.packageComponents);
  if (!snapshot || !snapshot.net.equals(row.net) || !snapshot.cost.equals(row.cost)) throw new ConflictException("Saved package pricing requires review");
  return row;
}

export async function packageSubmission(db: PrismaService, user: AuthUser, key: unknown) {
  assertCan(user, "umrah.create");
  const row = await db.umrahBooking.findUnique({ where: { id: identity(user, key) }, select: selection });
  if (!row) throw new NotFoundException("Package voucher is not confirmed");
  assertBranch(user, row.branchId);
  await assertPeopleLinks(db, user, row);
  await assertPeopleLinksInBranch(db, row, row.branchId);
  return checkedPackage(row);
}

export async function postPackageVoucher(db: PrismaService, seq: SequenceService, audit: AuditService, accounting: AccountingService, user: AuthUser, raw: unknown, key: unknown) {
  assertCan(user, "umrah.create");
  const input = packageVoucherInput(raw), id = identity(user, key), branchId = input.branchId || user.defaultBranchId;
  assertBranch(user, branchId);
  if (!branchId) throw new NotFoundException("Select a package branch");
  const snapshot = input.components.map(row => ({ ...row, supplierId: row.supplierId ?? null }));
  const fingerprint = createHash("sha256").update(JSON.stringify({ date: input.date, customerId: input.customerId, branchId, notes: input.notes, components: snapshot, context: input.context })).digest("hex");
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 22))::text`;
    const saved = await tx.umrahBooking.findUnique({ where: { id } });
    if (saved) {
      if (saved.packageSubmissionHash !== fingerprint || saved.branchId !== branchId) throw new ConflictException("Package submission changed; review the saved voucher before posting again");
      assertBranch(user, saved.branchId);
      await assertPeopleLinks(tx, user, saved);
      await assertPeopleLinksInBranch(tx, saved, saved.branchId);
      return checkedPackage(await tx.umrahBooking.findUniqueOrThrow({ where: { id }, select: selection }));
    }
    await assertBaseCurrency(tx, { currency: "PKR" });
    await tx.$queryRaw`SELECT id FROM "Branch" WHERE id = ${branchId} FOR SHARE`;
    const branch = await tx.branch.findUnique({ where: { id: branchId } });
    if (!branch || branch.status !== "ACTIVE") throw new NotFoundException("Package branch unavailable");
    const passengerIds = input.components.map(row => row.passengerId).filter((id): id is string => !!id).sort();
    let packagePassengers: { id: string; passportNumber: string | null }[] = [];
    if (passengerIds.length) {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Passenger" WHERE id IN (${Prisma.join(passengerIds)}) ORDER BY id FOR SHARE`);
      packagePassengers = await tx.passenger.findMany({ where: { id: { in: passengerIds }, customerId: input.customerId, deletedAt: null }, select: { id: true, passportNumber: true } });
      if (packagePassengers.length !== passengerIds.length) throw new NotFoundException("Linked package passengers must belong to its billing customer");
    }
    await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${input.customerId} FOR SHARE`;
    const customer = await tx.customer.findUnique({ where: { id: input.customerId } });
    if (!customer || customer.deletedAt) throw new NotFoundException("Package customer unavailable");
    if (customer.leadId) await tx.$queryRaw`SELECT id FROM "Lead" WHERE id = ${customer.leadId} FOR SHARE`;
    await assertPeopleLinks(tx, user, input);
    await assertPeopleLinksInBranch(tx, input, branchId);
    const suppliers = [...new Set(input.components.map(row => row.supplierId).filter((id): id is string => !!id))].sort();
    if (suppliers.length) {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Supplier" WHERE id IN (${Prisma.join(suppliers)}) ORDER BY id FOR SHARE`);
      if (await tx.supplier.count({ where: { id: { in: suppliers }, status: "ACTIVE", deletedAt: null } }) !== suppliers.length) throw new NotFoundException("Package supplier unavailable");
    }
    const bookingNumber = await seq.next("umr-bk", "UMR", tx), date = new Date(input.date);
    await tx.umrahBooking.create({ data: { id, bookingNumber, customerId: input.customerId, branchId,
      cost: input.cost, sellingPrice: input.net, net: input.net, balance: input.net, paid: 0, profit: input.net.minus(input.cost),
      status: "DRAFT", workflowStep: "Draft", notes: input.notes, packageComponents: { version: 1, date: input.date, components: snapshot }, packageSubmissionHash: fingerprint } });
    const visaRecordIds: string[] = [];
    if (passengerIds.length) {
      await tx.umrahBookingPassenger.createMany({ data: passengerIds.map(passengerId => ({ bookingId: id, passengerId })) });
      for (const [index, component] of input.components.entries()) if (component.passengerId) {
        const visaId = "pv_" + createHash("sha256").update(JSON.stringify([id, index])).digest("hex");
        visaRecordIds.push(visaId);
        await tx.umrahVisa.create({ data: { id: visaId, bookingId: id, passengerId: component.passengerId, supplierId: component.supplierId, status: "DOCUMENT_PENDING", passportNumber: packagePassengers.find(row => row.id === component.passengerId)?.passportNumber, cost: component.cost, sellingPrice: component.net } });
      }
    }
    await writeInvoiceContext(tx, user, "PACKAGE", id, branchId, input.context);
    if (input.components.some(row => row.foreignPricing)) {
      await postPackageQuotationJournals(tx, accounting, user.id, { id, bookingNumber, customerId: input.customerId, branchId, date }, input);
    } else {
    await accounting.postSale({ db: tx, userId: user.id, module: "umrah", sourceId: id, customerId: input.customerId, branchId, amount: input.net, date, memo: `Package voucher ${bookingNumber}` });
    // One parent COST journal, preserving every supplier leg without postCost's per-source deduplication.
    if (input.cost.greaterThan(0)) {
      const codes = await tx.chartOfAccount.findMany({ where: { code: { in: [GL.COGS, GL.AP] } }, select: { id: true, code: true } });
      const account = (code: string) => { const found = codes.find(row => row.code === code); if (!found) throw new NotFoundException("Package posting account unavailable"); return found.id; };
      const buying = new Map<string, Prisma.Decimal>();
      for (const row of input.components) if (row.supplierId && money(row.cost).greaterThan(0)) buying.set(row.supplierId, (buying.get(row.supplierId) ?? new Prisma.Decimal(0)).plus(row.cost));
      await accounting.postJournal({ db: tx, userId: user.id, module: "umrah", sourceId: id, kind: "COST", branchId, date, memo: `Package cost ${bookingNumber}`,
        lines: [{ accountId: account(GL.COGS), debit: input.cost, credit: 0 }, ...[...buying].map(([supplierId, cost]) => ({ accountId: account(GL.AP), debit: 0, credit: cost, partyType: "supplier", partyId: supplierId }))] });
    }
    }
    await audit.log({ db: tx, userId: user.id, action: "SUBMIT_PACKAGE_VOUCHER", entity: "UmrahBooking", entityId: id, after: { bookingNumber, componentCount: input.components.length, ...(visaRecordIds.length ? { visaRecordIds } : {}) } });
    return checkedPackage(await tx.umrahBooking.findUniqueOrThrow({ where: { id }, select: selection }));
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 10000, timeout: 30000 });
}
