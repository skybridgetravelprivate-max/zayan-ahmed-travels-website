import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { readForeignPricing } from "../../../../packages/config/foreign-pricing.cjs";

export function readTransportQuotation(booking: { foreignPricing?: unknown; cost: Prisma.Decimal; sellingPrice: Prisma.Decimal }) {
  try {
    const quote = readForeignPricing(booking.foreignPricing);
    if (quote && (quote.buying.baseAmount !== booking.cost.toFixed(2) || quote.selling.baseAmount !== booking.sellingPrice.toFixed(2))) throw new Error("Mismatch");
    return quote;
  } catch { throw new ConflictException("Saved transport quotation requires review"); }
}
