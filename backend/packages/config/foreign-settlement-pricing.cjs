"use strict";
const { readForeignLinePricing, foreignLinePricing } = require("./foreign-pricing.cjs");
const cents = value => BigInt(value.replace(".", ""));
const format = value => `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
/** Explicit PKR receipt against complete original quoted AR lines; no inferred partial allocation. */
function foreignSettlementPricing(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !["currency", "roe", "lines"].includes(key)) || raw.currency === "PKR" || !Array.isArray(raw.lines) || !raw.lines.length || raw.lines.length > 100) throw new Error("Select 1–100 complete foreign receivable lines");
  const ids = new Set(); let native = 0n, booked = 0n;
  const lines = raw.lines.map(row => {
    if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).some(key => !["lineId", "quotation"].includes(key)) || typeof row.lineId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(row.lineId) || ids.has(row.lineId)) throw new Error("Select each receivable line once");
    const quotation = readForeignLinePricing(row.quotation);
    if (!quotation || quotation.currency !== raw.currency || quotation.amount === "0.00" || quotation.baseAmount === "0.00") throw new Error("Selected receivable lines must have one positive original currency");
    ids.add(row.lineId); native += cents(quotation.amount); booked += cents(quotation.baseAmount);
    return { lineId: row.lineId, quotation };
  }).sort((a,b) => a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0);
  const settlement = foreignLinePricing({ currency: raw.currency, amount: format(native), roe: raw.roe, action: "MULTIPLY" });
  if (settlement.baseAmount === "0.00" || booked > 999999999999999999n) throw new Error("Recorded PKR settlement amount is outside the supported range");
  let cumulative = 0n, allocated = 0n;
  const allocations = lines.map(row => {
    cumulative += cents(row.quotation.amount);
    const converted = foreignLinePricing({ currency: raw.currency, amount: format(cumulative), roe: settlement.roe, action: "MULTIPLY" });
    const current = cents(converted.baseAmount), receivedPKR = format(current - allocated); allocated = current;
    return { ...row, nativeAmount: row.quotation.amount, bookedPKR: row.quotation.baseAmount, receivedPKR };
  });
  const delta = cents(settlement.baseAmount) - booked;
  return { version: 1, currency: settlement.currency, roe: settlement.roe, nativeAmount: settlement.amount, bookedPKR: format(booked), receivedPKR: settlement.baseAmount, gainPKR: format(delta > 0n ? delta : 0n), lossPKR: format(delta < 0n ? -delta : 0n), allocations };
}
module.exports = { foreignSettlementPricing };
