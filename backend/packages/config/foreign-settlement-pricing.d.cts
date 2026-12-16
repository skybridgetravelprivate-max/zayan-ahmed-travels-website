import type { ForeignLineSnapshot } from "./foreign-pricing.cjs";
export type ForeignSettlementPricingInput = { currency: string; roe: string; lines: { lineId: string; quotation: ForeignLineSnapshot }[] };
export type ForeignSettlementPricing = { version: 1; currency: string; roe: string; nativeAmount: string; bookedPKR: string; receivedPKR: string; gainPKR: string; lossPKR: string; allocations: { lineId: string; quotation: ForeignLineSnapshot; nativeAmount: string; bookedPKR: string; receivedPKR: string }[] };
export function foreignSettlementPricing(raw: unknown): ForeignSettlementPricing;
