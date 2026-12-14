import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { readForeignPricing } from "../../../../packages/config/foreign-pricing.cjs";
import { sumMoney } from "./invoice-lines";

type Invoice = { kind: string; foreignPricing: unknown; net: Prisma.Decimal; cost: Prisma.Decimal; tax: Prisma.Decimal; discount: Prisma.Decimal;
  lines: { id: string; qty: number; foreignPricing: unknown; unitCost: Prisma.Decimal | null; unitPrice: Prisma.Decimal; amount: Prisma.Decimal }[] };

/** Same saved-evidence validation for financial review and customer printing. */
export function readVisaLineQuotations(invoice: Invoice) {
  const quotations = new Map(invoice.lines.map(line => {
    const quote = readForeignPricing(line.foreignPricing);
    if (quote && (invoice.kind !== "VISA" || line.qty !== 1 || quote.buying.baseAmount !== line.unitCost?.toFixed(2) || quote.selling.baseAmount !== line.unitPrice.toFixed(2) || !line.amount.equals(line.unitPrice))) throw new BadRequestException("Saved visa passenger quotation requires review");
    return [line.id, quote] as const;
  }));
  if ([...quotations.values()].some(Boolean) && (invoice.foreignPricing != null || invoice.lines.some(line => line.qty !== 1 || line.unitCost == null || !line.amount.equals(line.unitPrice)) || !sumMoney(invoice.lines.map(line => line.amount)).equals(invoice.net) || !sumMoney(invoice.lines.map(line => line.unitCost!)).equals(invoice.cost) || !invoice.tax.isZero() || !invoice.discount.isZero())) throw new BadRequestException("Saved visa quotation totals require review");
  return quotations;
}
