import { BadRequestException } from "@nestjs/common";
import { money } from "../finance/money";
import type { PrismaService } from "../common/prisma.service";

/** Catalog quotes in their stated currencies; never conversion or ticket posting. */
export async function validateTicketGroupTerms(db: PrismaService, data: Record<string, unknown>, before: Record<string, unknown> = {}) {
  const merged = { ...before, ...data };
  for (const field of ["groupName", "groupCategory", "pnr"]) {
    const value = merged[field];
    if (value != null && (typeof value !== "string" || !value.trim() || value.length > 300 || /[\u0000-\u001f\u007f]/.test(value))) throw new BadRequestException("Group references must be plain text, at most 300 characters");
  }
  for (const side of ["buying", "selling"]) {
    const currencyField = side + "CurrencyCode", code = merged[currencyField];
    const prices = ["Adult", "Child", "Infant"].map(kind => side + kind + "Price");
    if (prices.some(field => merged[field] != null) && !code) throw new BadRequestException("Select a currency for the recorded group prices");
    if (code != null) {
      if (typeof code !== "string" || !/^[A-Z]{3}$/.test(code) || !await db.currency.findUnique({ where: { code }, select: { id: true } })) throw new BadRequestException("Use an existing three-letter currency code");
    }
    for (const field of prices) if (Object.hasOwn(data, field) && data[field] != null) data[field] = money(data[field]).toFixed(2);
  }
  if (Object.hasOwn(data, "supplierId") && data.supplierId != null) {
    const supplier = await db.supplier.findFirst({ where: { id: String(data.supplierId), deletedAt: null, status: "ACTIVE" }, select: { id: true } });
    if (!supplier) throw new BadRequestException("Supplier is unavailable");
  }
  if (merged.status && !["OPEN", "CLOSED"].includes(String(merged.status))) throw new BadRequestException("Group status must be OPEN or CLOSED");
}
