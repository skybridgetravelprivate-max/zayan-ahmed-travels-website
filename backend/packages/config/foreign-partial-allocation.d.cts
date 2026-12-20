import type { ForeignLineSnapshot } from "./foreign-pricing.cjs";

export type ForeignPartialAllocationInput = {
  quotation: ForeignLineSnapshot;
  allocatedNativeAmount: string;
  allocatedBookedPKR: string;
  nativeAmount: string;
  roe: string;
  direction: "RECEIPT" | "PAYMENT";
};
export type ForeignPartialAllocationPricing = {
  version: 1;
  basis: "CUMULATIVE_ORIGINAL_CONVERSION";
  direction: "RECEIPT" | "PAYMENT";
  quotation: ForeignLineSnapshot;
  before: ForeignLineSnapshot;
  after: ForeignLineSnapshot;
  cashQuotation: ForeignLineSnapshot;
  nativeAmount: string;
  bookedPKR: string;
  actualPKR: string;
  gainPKR: string;
  lossPKR: string;
  allocatedNativeAmount: string;
  allocatedBookedPKR: string;
  remainingNativeAmount: string;
  remainingBookedPKR: string;
  complete: boolean;
};
export function foreignPartialAllocationPricing(raw: unknown): ForeignPartialAllocationPricing;
export function readForeignPartialAllocationPricing(raw: unknown): ForeignPartialAllocationPricing;
