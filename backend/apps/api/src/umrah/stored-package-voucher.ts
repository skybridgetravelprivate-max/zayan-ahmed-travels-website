import { BadRequestException } from "@nestjs/common";
import { packageVoucherInput } from "./package-voucher-input";
import { readForeignPricing } from "../../../../packages/config/foreign-pricing.cjs";

/** Internal financial snapshot; callers must explicitly project customer-facing fields. */
export function storedPackageFinancials(raw: unknown) {
  if (raw == null) return null;
  const fail = () => { throw new BadRequestException("Stored package components need review"); };
  if (typeof raw !== "object" || Array.isArray(raw)) return fail();
  const value = raw as Record<string, unknown>;
  if (value.version !== 1 || !Array.isArray(value.components)) return fail();
  const rows = value.components.map(raw => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail();
    const row = raw as Record<string, unknown>;
    if (!Number.isSafeInteger(row.qty) || typeof row.cost !== "string" || typeof row.net !== "string") return fail();
    if (row.flights !== undefined && (!Array.isArray(row.flights) || (row.kind !== "TICKET" && row.flights.length))) return fail();
    try { readForeignPricing(row.foreignPricing); } catch { return fail(); }
    return row;
  });
  const parsed = packageVoucherInput({ date: value.date, customerId: "snapshot", components: rows.map(row => {
    const quote = readForeignPricing(row.foreignPricing);
    const side = (value: NonNullable<typeof quote>["buying"]) => ({ currency: value.currency, amount: value.amount, roe: value.roe });
    return { kind: row.kind, description: row.description, qty: row.qty, buying: row.buying, selling: row.selling, supplierId: row.supplierId ?? undefined, ...(row.passengerId !== undefined ? { passengerId: row.passengerId } : {}), ...(Array.isArray(row.flights) && row.flights.length ? { flights: row.flights } : {}), ...(quote ? { foreignPricing: { buying: side(quote.buying), selling: side(quote.selling) } } : {}) };
  }) });
  for (const [index, row] of rows.entries()) if (row.cost !== parsed.components[index].cost || row.net !== parsed.components[index].net) return fail();
  return { date: parsed.date, net: parsed.net, cost: parsed.cost, components: parsed.components };
}

/** Validate the versioned posting snapshot and project only customer-facing fields. */
export function storedPackageVoucher(raw: unknown) {
  const parsed = storedPackageFinancials(raw);
  if (!parsed) return null;
  return { date: parsed.date, net: parsed.net, components: parsed.components.map(row => ({ kind: row.kind, description: row.description, qty: row.qty, selling: row.selling, net: row.net, flights: row.flights, ...(row.foreignPricing ? { sellingQuotation: row.foreignPricing.selling } : {}) })) };
}
