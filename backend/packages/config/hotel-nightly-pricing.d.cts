import type { ForeignPricingInput, ForeignPricingSnapshot } from "./foreign-pricing.cjs";
export type HotelNightlyPricing = { version: 1; nightly: ForeignPricingInput; quotation: ForeignPricingSnapshot; roomCosts: string[]; roomSelling: string[] };
export function hotelNightlyPricing(raw: unknown, nights: number, rooms: number): HotelNightlyPricing;
export function readHotelNightlyPricing(raw: unknown, nights: number, rooms: number): HotelNightlyPricing;
