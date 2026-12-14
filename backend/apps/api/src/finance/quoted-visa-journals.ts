import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { AccountingService, JournalLineInput } from "./accounting.service";
import { GL } from "./accounting.service";
import { journalForeignSide } from "./journal-quotation";
import { sumMoney } from "./invoice-lines";
import { readForeignPricing, type ForeignPricingSnapshot } from "../../../../packages/config/foreign-pricing.cjs";

/** Parent owns the transaction and scope. Each passenger keeps its own rounded quote. */
export async function postQuotedVisaJournals(tx: Prisma.TransactionClient, accounting: AccountingService, userId: string,
  invoice: { id: string; invoiceNumber: string; customerId: string; supplierId?: string; branchId: string; date: Date; net: Prisma.Decimal; cost: Prisma.Decimal },
  rows: { amount: Prisma.Decimal; cost: Prisma.Decimal }[], quotations: (ForeignPricingSnapshot | null)[]) {
  if (rows.length !== quotations.length || !sumMoney(rows.map(row => row.amount)).equals(invoice.net) || !sumMoney(rows.map(row => row.cost)).equals(invoice.cost)) throw new BadRequestException("Visa quotation lines do not reconcile with the invoice");
  const cache = new Map<string, string>();
  const account = async (code: string) => {
    let id = cache.get(code);
    if (!id) { id = (await accounting.accountByCode(code, tx)).id; cache.set(code, id); }
    return id;
  };
  const saleLines: JournalLineInput[] = [], costLines: JournalLineInput[] = [];
  for (const [index, row] of rows.entries()) {
    const quote = readForeignPricing(quotations[index]);
    if (quote && (quote.selling.baseAmount !== row.amount.toFixed(2) || quote.buying.baseAmount !== row.cost.toFixed(2))) throw new BadRequestException("Visa passenger quotation does not match its PKR prices");
    if (row.amount.greaterThan(0)) {
      const pricing = quote ? { foreignPricing: journalForeignSide(quote.selling) } : {};
      saleLines.push({ accountId: await account(GL.AR), debit: row.amount, credit: 0, partyType: "customer", partyId: invoice.customerId, ...pricing },
        { accountId: await account(GL.VISA), debit: 0, credit: row.amount, ...pricing });
    }
    if (row.cost.greaterThan(0)) {
      if (!invoice.supplierId) throw new BadRequestException("Select the visa invoice supplier");
      const pricing = quote ? { foreignPricing: journalForeignSide(quote.buying) } : {};
      costLines.push({ accountId: await account(GL.COGS), debit: row.cost, credit: 0, ...pricing },
        { accountId: await account(GL.AP), debit: 0, credit: row.cost, partyType: "supplier", partyId: invoice.supplierId, ...pricing });
    }
  }
  const base = { db: tx, userId, module: "visa", sourceId: invoice.id, branchId: invoice.branchId, date: invoice.date };
  const sale = saleLines.length ? await accounting.postJournal({ ...base, kind: "SALE", memo: `Visa invoice ${invoice.invoiceNumber}`, lines: saleLines }) : undefined;
  if (costLines.length) await accounting.postJournal({ ...base, kind: "COST", memo: `Visa cost ${invoice.invoiceNumber}`, lines: costLines });
  return sale;
}
