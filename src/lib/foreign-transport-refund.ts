import {foreignLinePricing,readForeignPricing,type ForeignPricingSnapshot} from "../../backend/packages/config/foreign-pricing.cjs";
import {moneyCents} from "./accounting-money";
export type ForeignTransportPreviewRow={bookingId:string;original:ForeignPricingSnapshot;receipt:{currency:string;nativeAmount:string;bookedPKR:string;actualPKR:string};receiptDate:string;reviewToken:string};
export type ForeignTransportPreview={invoiceId:string;invoiceNumber:string;branchId:string;invoiceDate:string;rows:ForeignTransportPreviewRow[]};
export type ForeignTransportRefundMetadata={currency:string;nativeRefund:string;roe:string;customerFeeNative:string};
const id=(value:unknown)=>typeof value==="string"&&/^[A-Za-z0-9_-]{1,100}$/.test(value);
const date=(value:unknown)=>typeof value==="string"&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const amount=(value:unknown)=>typeof value==="string"&&/^\d{1,16}\.\d{2}$/.test(value);
export function verifiedForeignTransportPreview(raw:unknown,invoiceId:string):ForeignTransportPreview{
 const value=raw as ForeignTransportPreview;
 if(!value||value.invoiceId!==invoiceId||typeof value.invoiceNumber!=="string"||!id(value.branchId)||!date(value.invoiceDate)||!Array.isArray(value.rows)||!value.rows.length||value.rows.length>25||new Set(value.rows.map(row=>row.bookingId)).size!==value.rows.length)throw new Error("Quoted refund preview could not be verified.");
 for(const row of value.rows){const quote=readForeignPricing(row.original),receipt=row.receipt;if(!id(row.bookingId)||!quote||quote.selling.currency==="PKR"||!date(row.receiptDate)||!/^([a-f0-9]{64})$/.test(row.reviewToken)||!receipt||receipt.currency!==quote.selling.currency||receipt.nativeAmount!==quote.selling.amount||receipt.bookedPKR!==quote.selling.baseAmount||!amount(receipt.actualPKR)||moneyCents(receipt.actualPKR)<=BigInt(0))throw new Error("Original quoted receipt requires review.");}
 return value;
}
export function verifyForeignTransportRefundLine(line:{originalPaid:string;customerFee:string;supplierFee:string;refundAmount:string;foreign?:ForeignTransportRefundMetadata},original:ForeignPricingSnapshot|null|undefined){
 const value=line.foreign;
 if(!original||!value||value.currency!==original.selling.currency||![line.originalPaid,line.customerFee,line.supplierFee,line.refundAmount,value.nativeRefund,value.customerFeeNative].every(amount)||moneyCents(line.originalPaid)<=BigInt(0)||moneyCents(value.nativeRefund)+moneyCents(value.customerFeeNative)!==moneyCents(original.selling.amount))throw new Error("Recorded native refund and original quotation do not reconcile.");
 const payout=foreignLinePricing({currency:value.currency,amount:value.nativeRefund,roe:value.roe,action:"MULTIPLY"}),fee=foreignLinePricing({currency:value.currency,amount:value.customerFeeNative,roe:original.selling.roe,action:"MULTIPLY"});
 if(payout.baseAmount!==line.refundAmount||fee.baseAmount!==line.customerFee||moneyCents(line.supplierFee)>moneyCents(original.buying.baseAmount))throw new Error("Recorded actual payout or retained fee requires review.");
}
