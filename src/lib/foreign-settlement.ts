import { foreignLinePricing, readForeignLinePricing, quotationCurrencies, type ForeignLineSnapshot } from "../../backend/packages/config/foreign-pricing.cjs";
import { moneyCents } from "./accounting-money";

export const foreignReceiptSources = ["bookingId", "ticketSaleId", "hotelBookingId", "transportBookingId", "serviceInvoiceId"] as const;
export type ForeignCandidate = { lineId: string; invoiceKey: string; reference: string; source: string; date: string; quotation: ForeignLineSnapshot; reviewToken: string };
export type ForeignCandidates = { customer: string; branch: string; currency: string; receivedCurrency: "PKR"; excluded: number; rows: ForeignCandidate[] };
export type SavedForeignSettlement = { id: string; settlementNumber: string; date: string; customer: string; currency: string; roe: string; method: string; nativeAmount: string; bookedPKR: string; receivedPKR: string; gainPKR: string; lossPKR: string; fxAccount: { code: string; name: string } | null; allocations: { receiptId: string; receiptNo: string; source: string; reference: string; nativeAmount: string; bookedPKR: string; receivedPKR: string }[] };
const id = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);
const day = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const currency = (value: unknown) => typeof value === "string" && value !== "PKR" && quotationCurrencies.includes(value);
export function verifiedForeignCandidates(raw: unknown, expectedCurrency: string): ForeignCandidates {
  const value = raw as ForeignCandidates;
  if (!value || typeof value.customer !== "string" || typeof value.branch !== "string" || value.currency !== expectedCurrency || !currency(value.currency) || value.receivedCurrency !== "PKR" || !Number.isSafeInteger(value.excluded) || value.excluded < 0 || !Array.isArray(value.rows) || value.rows.length > 100 || new Set(value.rows.map(row => row.lineId)).size !== value.rows.length) throw new Error("Original quotation candidates could not be verified.");
  for (const row of value.rows) {
    const quote = readForeignLinePricing(row.quotation);
    if (!id(row.lineId) || typeof row.invoiceKey !== "string" || !row.invoiceKey || row.invoiceKey.length > 220 || typeof row.reference !== "string" || row.reference.length > 200 || !foreignReceiptSources.includes(row.source as typeof foreignReceiptSources[number]) || !day(row.date) || !/^[a-f0-9]{64}$/.test(row.reviewToken) || !quote || quote.currency !== value.currency || moneyCents(quote.amount) <= BigInt(0) || moneyCents(quote.baseAmount) <= BigInt(0)) throw new Error("An original receivable quotation requires review.");
  }
  return value;
}
export function verifiedForeignSettlement(raw: unknown): SavedForeignSettlement {
  const value = raw as SavedForeignSettlement & { receivedCurrency?: string };
  if (!value || !/^fs_[a-f0-9]{64}$/.test(value.id) || typeof value.settlementNumber !== "string" || typeof value.customer !== "string" || !day(value.date) || !currency(value.currency) || value.receivedCurrency !== "PKR" || !["CASH","BANK"].includes(value.method) || !Array.isArray(value.allocations) || !value.allocations.length || value.allocations.length > 25 || new Set(value.allocations.map(row => row.receiptId)).size !== value.allocations.length) throw new Error("Saved foreign settlement could not be verified. Check its history before posting again.");
  const conversion = foreignLinePricing({ currency: value.currency, amount: value.nativeAmount, roe: value.roe, action: "MULTIPLY" });
  if (![value.nativeAmount,value.bookedPKR,value.receivedPKR,value.gainPKR,value.lossPKR].every(amount => typeof amount === "string" && /^\d{1,16}\.\d{2}$/.test(amount))) throw new Error("Saved settlement amounts are incomplete.");
  let native = BigInt(0), booked = BigInt(0), received = BigInt(0);
  for (const row of value.allocations) {
    if (!id(row.receiptId) || typeof row.receiptNo !== "string" || typeof row.reference !== "string" || ![row.nativeAmount,row.bookedPKR,row.receivedPKR].every(amount => typeof amount === "string" && /^\d{1,16}\.\d{2}$/.test(amount)) || !foreignReceiptSources.includes(row.source as typeof foreignReceiptSources[number]) || moneyCents(row.nativeAmount) <= BigInt(0) || moneyCents(row.bookedPKR) <= BigInt(0)) throw new Error("Saved foreign allocations require review.");
    native += moneyCents(row.nativeAmount); booked += moneyCents(row.bookedPKR); received += moneyCents(row.receivedPKR);
  }
  const gain = moneyCents(value.gainPKR), loss = moneyCents(value.lossPKR);
  if (native !== moneyCents(value.nativeAmount) || booked !== moneyCents(value.bookedPKR) || received !== moneyCents(value.receivedPKR) || conversion.baseAmount !== value.receivedPKR || received <= BigInt(0) || gain - loss !== received - booked || (gain > BigInt(0) && loss > BigInt(0))) throw new Error("Saved native, cash and settlement-difference totals do not reconcile.");
  if (gain + loss > BigInt(0) ? !value.fxAccount || typeof value.fxAccount.code !== "string" || typeof value.fxAccount.name !== "string" : value.fxAccount !== null) throw new Error("Saved settlement-difference ledger requires review.");
  return value;
}
