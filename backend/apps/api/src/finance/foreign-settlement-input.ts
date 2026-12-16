import { BadRequestException, ForbiddenException, ServiceUnavailableException } from "@nestjs/common";
import { createHash } from "node:crypto";
import type { AuthUser } from "../auth/auth.types";
import { foreignLinePricing, quotationCurrencies } from "../../../../packages/config/foreign-pricing.cjs";

export function foreignSettlementAuthority(user: AuthUser, write = false) {
  if (!user.isSuperAdmin) throw new ForbiddenException("Global finance authorization is required");
  if (write && process.env.RECEIPT_WRITES_DISABLED && process.env.RECEIPT_WRITES_DISABLED !== "false") throw new ServiceUnavailableException("Receipt writes are temporarily disabled");
}
export function foreignSettlementReference(raw: unknown): string {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(raw)) throw new BadRequestException("Select a valid settlement reference");
  return raw;
}
export function foreignSettlementDay(raw: unknown): string {
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || !Number.isFinite(Date.parse(raw)) || new Date(raw).getUTCFullYear() < 1 || new Date(raw).toISOString().slice(0,10) !== raw) throw new BadRequestException("Select a valid UTC settlement date");
  return raw;
}
export function foreignSettlementInput(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequestException("Expected a reviewed foreign settlement");
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).some(key => !["date","customerId","branchId","currency","roe","method","fxAccountId","lines","reviewed"].includes(key)) || value.reviewed !== true || !["CASH","BANK"].includes(String(value.method)) || typeof value.currency !== "string" || value.currency === "PKR" || !quotationCurrencies.includes(value.currency) || !Array.isArray(value.lines) || !value.lines.length || value.lines.length > 100) throw new BadRequestException("Review 1–100 complete quoted balances across up to 25 invoices and an explicit CASH/BANK method");
  const lines = value.lines.map(raw => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequestException("Invalid reviewed receivable line");
    const row = raw as Record<string, unknown>;
    if (Object.keys(row).some(key => !["lineId","reviewToken"].includes(key)) || typeof row.reviewToken !== "string" || !/^[a-f0-9]{64}$/.test(row.reviewToken)) throw new BadRequestException("Refresh and review the original quotation lines");
    return { lineId: foreignSettlementReference(row.lineId), reviewToken: row.reviewToken };
  }).sort((a,b) => a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0);
  if (new Set(lines.map(row => row.lineId)).size !== lines.length) throw new BadRequestException("Select each receivable line once");
  let roe: string;
  try { roe = foreignLinePricing({ currency: value.currency, amount: "1", roe: value.roe, action: "MULTIPLY" }).roe; }
  catch { throw new BadRequestException("Enter a valid agreed PKR settlement ROE"); }
  return { date: foreignSettlementDay(value.date), customerId: foreignSettlementReference(value.customerId), branchId: foreignSettlementReference(value.branchId), currency: value.currency, roe, method: value.method as "CASH" | "BANK", fxAccountId: value.fxAccountId === undefined ? null : foreignSettlementReference(value.fxAccountId), lines, reviewed: true as const };
}
export const foreignSettlementFingerprint = (input: ReturnType<typeof foreignSettlementInput>) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
