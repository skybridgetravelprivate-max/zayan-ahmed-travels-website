import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import type { PrismaService } from "../common/prisma.service";
import type { AuditService } from "../common/audit.service";
import type { AuthUser } from "../auth/auth.types";
import { assertPeopleLinksInBranch } from "../auth/record-scope";
import { submissionId } from "../common/submission-id";
import type { AccountingService } from "./accounting.service";
import { assertBaseCurrency } from "./base-currency";
import { invoiceLines, sumMoney } from "./invoice-lines";
import { money } from "./money";
import { invoiceContextInput, writeInvoiceContext } from "./invoice-context";
import type { SequenceService } from "../common/sequence.service";
import { foreignPricing } from "../../../../packages/config/foreign-pricing.cjs";
import { validateVisaInvoiceLinks } from "./visa-invoice-links";
import { postQuotedVisaJournals } from "./quoted-visa-journals";

export type InvoiceKind = "GENERAL" | "VISA";
export function serviceVoucherInput(body: unknown, kind: InvoiceKind = "GENERAL") {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequestException("Expected an invoice");
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => !["date", "branchId", "customerId", "supplierId", "notes", "tax", "discount", "lines", "context", "foreignPricing"].includes(k))) throw new BadRequestException("Unsupported invoice field");
  let pricing: ReturnType<typeof foreignPricing> | undefined;
  if (input.foreignPricing !== undefined) {
    if (kind !== "GENERAL") throw new BadRequestException("Foreign pricing is supported only on general invoices");
    try { pricing = foreignPricing(input.foreignPricing); }
    catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "Invalid foreign pricing"); }
  }
  const reference = (value: unknown, required = false) => {
    if (!required && (value === undefined || value === null || value === "")) return undefined;
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) throw new BadRequestException("Select a valid invoice account");
    return value;
  };
  if (typeof input.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !Number.isFinite(Date.parse(input.date)) || new Date(input.date).toISOString().slice(0, 10) !== input.date) throw new BadRequestException("A valid invoice date is required");
  if (input.notes !== undefined && (typeof input.notes !== "string" || input.notes.length > 2000)) throw new BadRequestException("Invoice notes must be at most 2000 characters");
  if (!Array.isArray(input.lines) || input.lines.some(line => !line || typeof line !== "object" || Array.isArray(line) || Object.keys(line).some(k => !["serviceId", "description", "qty", "unitPrice", "cost", ...(kind === "VISA" ? ["visaDetails", "passengerId", "visaApplicationId", "foreignPricing"] : [])].includes(k)) || !["string", "number"].includes(typeof line.cost) || !["string", "number"].includes(typeof line.unitPrice))) throw new BadRequestException("Provide selling and buying rates for each invoice line");
  const lines = invoiceLines(input.lines);
  const lineQuotes = kind === "VISA" ? input.lines.map((line, index) => {
    if (line.foreignPricing === undefined) return null;
    let quote: ReturnType<typeof foreignPricing>;
    try { quote = foreignPricing(line.foreignPricing); }
    catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "Invalid visa quotation"); }
    if (lines[index].qty !== 1 || !lines[index].cost.equals(quote.buying.baseAmount) || !lines[index].amount.equals(quote.selling.baseAmount)) throw new BadRequestException("Visa passenger quotations must match their quantity-one PKR buying and selling prices");
    return quote;
  }) : undefined;
  if (kind === "VISA" && lines.length > 50) throw new BadRequestException("Use at most 50 passengers per visa invoice");
  const selectedLinks = kind === "VISA" ? input.lines.map(line => {
    const passengerId = reference(line.passengerId), visaApplicationId = reference(line.visaApplicationId);
    if (visaApplicationId && !passengerId) throw new BadRequestException("Select a passenger when linking a visa application");
    return { ...(passengerId ? { passengerId } : {}), ...(visaApplicationId ? { visaApplicationId } : {}) };
  }) : undefined;
  if (selectedLinks) for (const field of ["passengerId", "visaApplicationId"] as const) {
    const ids = selectedLinks.map(row => row[field]).filter(Boolean);
    if (new Set(ids).size !== ids.length) throw new BadRequestException("Select each passenger and application only once per invoice");
  }
  const visaLinks = selectedLinks?.some(row => row.passengerId) ? selectedLinks : undefined;
  const visaDetails = kind === "VISA" ? input.lines.map(line => {
    const details = line.visaDetails;
    if (line.serviceId || line.qty !== 1 || !details || typeof details !== "object" || Array.isArray(details)) throw new BadRequestException("Use one passenger per visa line");
    const fields = ["fullName", "fatherName", "phone", "passportNo", "country", "visaType", "visaNumber", "travelDate", "exitDate"] as const;
    if (Object.keys(details).some(key => !fields.includes(key as typeof fields[number]))) throw new BadRequestException("Unsupported visa detail");
    const value = Object.fromEntries(fields.map(field => {
      const text = details[field] ?? "";
      if (typeof text !== "string" || text.length > 200 || /[\u0000-\u001f\u007f]/.test(text)) throw new BadRequestException("Invalid visa passenger detail");
      return [field, text.trim()];
    }));
    if (!value.fullName || !value.passportNo || !value.country) throw new BadRequestException("Passenger name, passport and country are required");
    for (const field of ["travelDate", "exitDate"]) if (value[field] && (!/^\d{4}-\d{2}-\d{2}$/.test(value[field]) || !Number.isFinite(Date.parse(value[field])) || new Date(value[field]).toISOString().slice(0, 10) !== value[field])) throw new BadRequestException("Invalid visa travel date");
    if (value.travelDate && value.exitDate && value.exitDate < value.travelDate) throw new BadRequestException("Exit must not precede travel");
    return value;
  }) : undefined;
  const sellingPrice = sumMoney(lines.map(line => line.amount));
  const cost = sumMoney(lines.map(line => line.cost));
  const scalar = (value: unknown) => { if (value !== undefined && !["string", "number"].includes(typeof value)) throw new BadRequestException("Use exact invoice amounts"); return money(value ?? 0); };
  const tax = scalar(input.tax), discount = scalar(input.discount);
  if (pricing && (lines.length !== 1 || lines[0].qty !== 1 || tax.greaterThan(0) || discount.greaterThan(0) || !cost.equals(pricing.buying.baseAmount) || !sellingPrice.equals(pricing.selling.baseAmount))) throw new BadRequestException("General foreign invoices require one quantity-one line matching the converted PKR totals, without separate tax or discount");
  const net = money(sellingPrice.plus(tax).minus(discount));
  const supplierId = reference(input.supplierId, cost.greaterThan(0));
  if (kind === "VISA" && (tax.greaterThan(0) || discount.greaterThan(0))) throw new BadRequestException("Enter final visa buying and selling rates without tax or discount adjustments");
  return { date: input.date, branchId: reference(input.branchId), customerId: reference(input.customerId, true)!, supplierId, notes: typeof input.notes === "string" ? input.notes.trim() : "", tax, discount, net, cost, sellingPrice, lines, ...(visaDetails ? { visaDetails } : {}), ...(visaLinks ? { visaLinks } : {}), ...(pricing ? { foreignPricing: pricing } : {}), ...(lineQuotes?.some(Boolean) ? { lineQuotes } : {}), context: invoiceContextInput(input.context) };
}

export async function postServiceVoucher(db: PrismaService, seq: SequenceService, accounting: AccountingService, audit: AuditService, user: AuthUser, body: unknown, key: unknown, kind: InvoiceKind = "GENERAL") {
  const module = kind === "VISA" ? "visa" : "service";
  const id = submissionId(`${module}-voucher`, [user.id], key).replace(":", "_");
  const input = serviceVoucherInput(body, kind);
  const branchId = input.branchId || user.defaultBranchId;
  const hash = createHash("sha256").update(JSON.stringify({ ...input, branchId: branchId ?? null })).digest("hex");
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${id}))`;
    const saved = await tx.serviceInvoice.findUnique({ where: { id }, include: { lines: true } });
    if (saved) {
      const proof = await tx.auditLog.findUnique({ where: { id } });
      if (saved.kind !== kind || (proof?.after as { requestHash?: string } | null)?.requestHash !== hash) throw new ConflictException("Invoice submission changed or requires review. Do not post again.");
      return saved;
    }
    if (await tx.auditLog.findUnique({ where: { id } }) || await tx.journalEntry.findFirst({ where: { module, sourceId: id } })) throw new ConflictException("An earlier invoice submission requires review. Do not post again.");
    if (!branchId) throw new BadRequestException("Select an invoice branch or set your default branch");
    await tx.$queryRaw`SELECT id FROM "Branch" WHERE id = ${branchId} FOR SHARE`;
    const branch = await tx.branch.findUnique({ where: { id: branchId } });
    if (!branch || branch.status !== "ACTIVE") throw new NotFoundException("Invoice branch unavailable");
    await assertBaseCurrency(tx, { currency: "PKR" });
    const visaSnapshots = await validateVisaInvoiceLinks(tx, branchId, input.customerId, input.visaLinks, input.visaDetails);
    await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${input.customerId} FOR SHARE`;
    const customer = await tx.customer.findUnique({ where: { id: input.customerId } });
    if (!customer || customer.deletedAt) throw new NotFoundException("Invoice customer unavailable");
    await assertPeopleLinksInBranch(tx, input, branchId);
    if (input.supplierId) {
      await tx.$queryRaw`SELECT id FROM "Supplier" WHERE id = ${input.supplierId} FOR SHARE`;
      const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId } });
      if (!supplier || supplier.deletedAt || supplier.status !== "ACTIVE") throw new NotFoundException("Invoice supplier unavailable");
    }
    for (const line of input.lines) {
      if (line.serviceId) {
        const service = await tx.service.findUnique({ where: { id: line.serviceId } });
        if (!service || service.deletedAt || service.status !== "ACTIVE") throw new NotFoundException("Invoice service unavailable");
      }
    }
    const date = new Date(input.date);
    const invoice = await tx.serviceInvoice.create({ data: { id, kind, ...(input.foreignPricing ? { foreignPricing: input.foreignPricing } : {}), invoiceNumber: await seq.next(kind === "VISA" ? "visa-inv" : "inv", kind === "VISA" ? "VSI" : "INV", tx), date, customerId: input.customerId, supplierId: input.supplierId, branchId, status: "POSTED", notes: input.notes, tax: input.tax, discount: input.discount, cost: input.cost, sellingPrice: input.sellingPrice, net: input.net, lines: { create: input.lines.map((line, index) => ({ serviceId: line.serviceId, description: line.description, qty: line.qty, unitPrice: line.unitPrice, unitCost: line.cost.div(line.qty), amount: line.amount, ...(input.lineQuotes?.[index] ? { foreignPricing: input.lineQuotes[index] } : {}), ...(input.visaDetails ? { visaDetails: { ...input.visaDetails[index], ...(visaSnapshots?.[index] || {}) } } : {}), ...(input.visaLinks?.[index] || {}) })) } }, include: { lines: true } });
    await writeInvoiceContext(tx, user, kind, invoice.id, branchId, input.context);
    let sale;
    if (input.lineQuotes) sale = await postQuotedVisaJournals(tx, accounting, user.id, { id: invoice.id, invoiceNumber: invoice.invoiceNumber, customerId: input.customerId, supplierId: input.supplierId, branchId, date, net: input.net, cost: input.cost }, input.lines, input.lineQuotes);
    else {
      sale = await accounting.postSale({ db: tx, userId: user.id, module, sourceId: invoice.id, amount: input.net, ...(input.foreignPricing ? { quotation: input.foreignPricing.selling } : {}), customerId: input.customerId, branchId, date, memo: `${kind === "VISA" ? "Visa" : "Service"} invoice ${invoice.invoiceNumber}` });
      await accounting.postCost({ db: tx, userId: user.id, module, sourceId: invoice.id, amount: input.cost, ...(input.foreignPricing ? { quotation: input.foreignPricing.buying } : {}), supplierId: input.supplierId, branchId, date, memo: `${kind === "VISA" ? "Visa" : "Service"} cost ${invoice.invoiceNumber}` });
    }
    const result = await tx.serviceInvoice.update({ where: { id }, data: { journalId: sale?.id }, include: { lines: true } });
    await audit.log({ id, db: tx, userId: user.id, action: "SUBMIT_SERVICE_INVOICE", entity: "serviceInvoice", entityId: id, after: { requestHash: hash } });
    return result;
  });
}
