export type TicketPricingInput = {
  baseFare: string; otherTaxes: string; sellingBase: string;
  extraTaxes: { code: string; amount: string }[];
  fareCharge: { basis: "BASIC" | "TOTAL"; amount: string };
  buyingPsf: string; partyCommission: string; airlineCommission: string;
  psf: string; partyWithholding: string; airlineWithholding: string;
};
export type TicketPricingSnapshot = TicketPricingInput & { version: 1; basis: "REVIEWED_PRICE_ADJUSTMENTS"; taxTotal: string; buying: string; selling: string };
export function ticketPricing(raw: unknown): TicketPricingSnapshot;
/** Exact half-up percentage entry aid; base must use the target amount's currency. */
export function ticketPercentageAmount(base: string, percentage: string): string;
export function readTicketPricing(raw: unknown): TicketPricingSnapshot | null;
export function customerTicketPricing(raw: unknown): Pick<TicketPricingInput, "sellingBase" | "fareCharge" | "psf" | "partyCommission" | "partyWithholding"> & { selling: string } | null;
