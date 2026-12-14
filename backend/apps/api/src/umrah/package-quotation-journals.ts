import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { GL, type AccountingService, type JournalLineInput } from "../finance/accounting.service";
import { journalForeignSide } from "../finance/journal-quotation";
import { money } from "../finance/money";
import { sumMoney } from "../finance/invoice-lines";
import type { packageVoucherInput } from "./package-voucher-input";

/** A quoted rate rounds once per unit. Repeat its original quote rather than reconverting a combined native amount. */
export async function postPackageQuotationJournals(tx: Prisma.TransactionClient, accounting: AccountingService, userId: string,
  booking: { id: string; bookingNumber: string; customerId: string; branchId: string; date: Date }, input: ReturnType<typeof packageVoucherInput>) {
  if (!sumMoney(input.components.map(row => money(row.net))).equals(input.net) || !sumMoney(input.components.map(row => money(row.cost))).equals(input.cost)) throw new BadRequestException("Package quotation totals do not reconcile");
  const cache = new Map<string, string>();
  const account = async (code: string) => { let id = cache.get(code); if (!id) { id = (await accounting.accountByCode(code, tx)).id; cache.set(code, id); } return id; };
  const sale: JournalLineInput[] = [], cost: JournalLineInput[] = [];
  for (const row of input.components) {
    const quote = row.foreignPricing;
    const units = quote ? row.qty : 1;
    if (units > 100) throw new BadRequestException("Too many quoted package units");
    for (let unit = 0; unit < units; unit++) {
      const selling = money(quote ? row.selling : row.net), buying = money(quote ? row.buying : row.cost);
      if (selling.greaterThan(0)) {
        const metadata = quote ? { foreignPricing: journalForeignSide(quote.selling) } : {};
        sale.push({ accountId: await account(GL.AR), debit: selling, credit: 0, partyType: "customer", partyId: booking.customerId, ...metadata },
          { accountId: await account(GL.UMRAH), debit: 0, credit: selling, ...metadata });
      }
      if (buying.greaterThan(0)) {
        if (!row.supplierId) throw new BadRequestException("Select the package component supplier");
        const metadata = quote ? { foreignPricing: journalForeignSide(quote.buying) } : {};
        cost.push({ accountId: await account(GL.COGS), debit: buying, credit: 0, ...metadata },
          { accountId: await account(GL.AP), debit: 0, credit: buying, partyType: "supplier", partyId: row.supplierId, ...metadata });
      }
    }
  }
  const base = { db: tx, userId, module: "umrah", sourceId: booking.id, branchId: booking.branchId, date: booking.date };
  if (sale.length) await accounting.postJournal({ ...base, kind: "SALE", memo: `Package voucher ${booking.bookingNumber}`, lines: sale });
  if (cost.length) await accounting.postJournal({ ...base, kind: "COST", memo: `Package cost ${booking.bookingNumber}`, lines: cost });
}
