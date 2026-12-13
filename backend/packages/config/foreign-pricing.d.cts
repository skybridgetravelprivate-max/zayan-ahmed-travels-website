export type ForeignPriceSide = { currency: string; amount: string; roe: string };
export type ForeignPricingInput = { buying: ForeignPriceSide; selling: ForeignPriceSide };
export type ForeignPricingSnapshot = { version: 1; baseCurrency: "PKR"; rounding: "HALF_UP"; buying: ForeignPriceSide & { baseAmount: string }; selling: ForeignPriceSide & { baseAmount: string } };
export const quotationCurrencies: readonly string[];
export function foreignPricing(raw: unknown): ForeignPricingSnapshot;
export function readForeignPricing(raw: unknown): ForeignPricingSnapshot | null;
