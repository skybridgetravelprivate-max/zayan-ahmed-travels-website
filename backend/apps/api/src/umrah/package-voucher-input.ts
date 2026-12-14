import { BadRequestException } from "@nestjs/common";
import { invoiceLines, sumMoney } from "../finance/invoice-lines";
import { money } from "../finance/money";
import { flightLegsInput } from "../workflows/flight-legs";
import { invoiceContextInput } from "../finance/invoice-context";
import { foreignPricing } from "../../../../packages/config/foreign-pricing.cjs";

export const PACKAGE_COMPONENTS = ["VISA", "TICKET", "HOTEL", "TRANSPORT"] as const;

export function packageVoucherInput(raw: unknown) {
  const object = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new BadRequestException("Expected package voucher details");
    return value as Record<string, unknown>;
  };
  const only = (row: Record<string, unknown>, allowed: string[]) => {
    if (Object.keys(row).some(key => !allowed.includes(key))) throw new BadRequestException("Unsupported package field");
  };
  const ref = (value: unknown, required = false) => {
    if (!required && value === undefined) return undefined;
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) throw new BadRequestException("Select a valid package account");
    return value;
  };
  const input = object(raw);
  only(input, ["date", "customerId", "branchId", "notes", "components", "context"]);
  if (typeof input.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !Number.isFinite(Date.parse(input.date)) || new Date(input.date).toISOString().slice(0, 10) !== input.date) throw new BadRequestException("Use a valid package date");
  if (input.notes !== undefined && (typeof input.notes !== "string" || input.notes.length > 2000)) throw new BadRequestException("Notes must be at most 2000 characters");
  if (!Array.isArray(input.components) || input.components.length < 1 || input.components.length > 100) throw new BadRequestException("Use between 1 and 100 package components");
  const components = input.components.map(raw => {
    const row = object(raw);
    only(row, ["kind", "description", "qty", "buying", "selling", "supplierId", "flights", "passengerId", "foreignPricing"]);
    if (!PACKAGE_COMPONENTS.includes(row.kind as typeof PACKAGE_COMPONENTS[number])) throw new BadRequestException("Choose visa, ticket, hotel or transport");
    if (row.buying === undefined || row.selling === undefined) throw new BadRequestException("Provide buying and selling rates for each component");
    const line = invoiceLines([{ description: row.description as string, qty: row.qty as number | undefined, cost: row.buying as string, unitPrice: row.selling as string }])[0];
    let quotation: ReturnType<typeof foreignPricing> | undefined;
    if (row.foreignPricing !== undefined) {
      try { quotation = foreignPricing(row.foreignPricing as Parameters<typeof foreignPricing>[0]); }
      catch { throw new BadRequestException("Invalid package unit quotation"); }
      if (quotation.buying.baseAmount !== money(row.buying).toFixed(2) || quotation.selling.baseAmount !== line.unitPrice.toFixed(2)) throw new BadRequestException("Package unit quotations must match their PKR rates");
      if ([quotation.buying, quotation.selling].some(side => side.amount !== "0.00" && side.baseAmount === "0.00")) throw new BadRequestException("Each nonzero quoted unit must convert to at least PKR 0.01");
    }
    const passengerId = ref(row.passengerId);
    if (passengerId && (row.kind !== "VISA" || line.qty !== 1)) throw new BadRequestException("A linked visa component requires one passenger and quantity one");
    const flights = flightLegsInput(row.flights);
    if (row.kind !== "TICKET" && row.flights !== undefined) throw new BadRequestException("Flight legs belong to ticket components");
    return { kind: row.kind as typeof PACKAGE_COMPONENTS[number], description: line.description, qty: line.qty,
      buying: money(row.buying).toFixed(2), selling: line.unitPrice.toFixed(2),
      cost: line.cost.toFixed(2), net: line.amount.toFixed(2), supplierId: ref(row.supplierId, line.cost.greaterThan(0)), flights, ...(passengerId ? { passengerId } : {}), ...(quotation ? { foreignPricing: quotation } : {}) };
  });
  if (components.reduce((n, row) => n + (row.foreignPricing ? row.qty : 0), 0) > 100) throw new BadRequestException("Use at most 100 quoted units per package; unit conversions round separately");
  const linkedPassengers = components.map(row => row.passengerId).filter(Boolean);
  if (new Set(linkedPassengers).size !== linkedPassengers.length) throw new BadRequestException("Select each visa passenger once per package");
  return { date: input.date, customerId: ref(input.customerId, true)!, branchId: ref(input.branchId),
    notes: typeof input.notes === "string" ? input.notes.trim() : "", components, context: invoiceContextInput(input.context),
    cost: sumMoney(components.map(row => money(row.cost))), net: sumMoney(components.map(row => money(row.net))) };
}
