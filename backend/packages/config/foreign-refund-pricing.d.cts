import type { ForeignPricingSnapshot, ForeignLineSnapshot } from "./foreign-pricing.cjs";
export type ForeignRefundInput = { original: unknown; receipt: {currency:string; nativeAmount:string; bookedPKR:string; actualPKR:string}; customerFeeNative:string; supplierFeeNative:string; refundROE:string };
export type ForeignRefundSnapshot = {version:1; original:ForeignPricingSnapshot; receipt:ForeignRefundInput["receipt"]; customerFee:ForeignLineSnapshot; retainedSupplierCost:ForeignLineSnapshot; payout:ForeignLineSnapshot; refundBookPKR:string; gainPKR:string; lossPKR:string};
export function foreignRefundPricing(raw:ForeignRefundInput):ForeignRefundSnapshot;
export function readForeignRefundPricing(raw:unknown):ForeignRefundSnapshot;
