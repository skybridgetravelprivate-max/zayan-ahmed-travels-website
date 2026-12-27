import { moneyCents, formatMoneyCents } from "./accounting-money";

export const receiptSources = ["bookingId", "ticketSaleId", "hotelBookingId", "transportBookingId", "starBookingId", "serviceInvoiceId"] as const;
export type ReceiptSource = typeof receiptSources[number];
export type ReceiptBalance = { source: ReceiptSource; sourceId: string; currency: "PKR"; total: string; paid: string; outstanding: string; canReceive: boolean };
const reference = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);
function exact(value: unknown) {
  if (typeof value !== "string" || !/^\d{1,13}\.\d{2}$/.test(value)) throw new Error("Receipt amounts could not be verified.");
  return moneyCents(value);
}
export function receiptBalance(raw: unknown, source: ReceiptSource, id: string): ReceiptBalance {
  const row = raw as ReceiptBalance;
  if (!row || row.source !== source || row.sourceId !== id || row.currency !== "PKR" || typeof row.canReceive !== "boolean") throw new Error("Invoice balance could not be verified.");
  const total = exact(row.total), paid = exact(row.paid), outstanding = exact(row.outstanding);
  if (paid > total || total - paid !== outstanding || (row.canReceive && outstanding === BigInt(0))) throw new Error("Invoice balance needs accounting review.");
  return row;
}
export function receiptConfirmation(raw: unknown, source: ReceiptSource, id: string, expected?: { amount: string; method: string }) {
  const row = raw as Record<string, unknown>;
  if (!row || !reference(row.id) || typeof row.receiptNo !== "string" || !/^[A-Za-z0-9/_-]{1,100}$/.test(row.receiptNo) || row[source] !== id || receiptSources.some(field => field !== source && row[field] != null) || !["CASH", "BANK"].includes(String(row.method))) throw new Error("This receipt does not confirm the selected invoice. Preserve its retry information and review receipt history.");
  const amount = exact(row.amount);
  if (amount <= BigInt(0) || (expected && (amount !== exact(expected.amount) || row.method !== expected.method))) throw new Error("Saved receipt amount or method differs. Review receipt history.");
  return { id: row.id as string, receiptNo: row.receiptNo, amount: formatMoneyCents(amount), method: row.method as string };
}
