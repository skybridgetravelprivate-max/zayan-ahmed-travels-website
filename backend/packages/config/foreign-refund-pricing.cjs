"use strict";
const {readForeignPricing,foreignLinePricing}=require("./foreign-pricing.cjs");
const cents=value=>{if(typeof value!=="string"||!/^\d{1,16}\.\d{2}$/.test(value))throw new Error("Use an exact nonnegative two-decimal amount");return BigInt(value.replace(".",""));};
const format=value=>(value/100n).toString()+"."+(value%100n).toString().padStart(2,"0");
/** Full original quoted invoice only. Explicit agreed refund ROE, no inverse PKR/native reconstruction. */
function foreignRefundPricing(raw){
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("Review original quotation and received cash before refunding");
 const original=readForeignPricing(raw.original); if(!original||cents(original.selling.amount)<=0n||cents(original.selling.baseAmount)<=0n)throw new Error("A positive original selling quotation is required");
 const receipt=raw.receipt;
 if(!receipt||receipt.currency!==original.selling.currency||receipt.nativeAmount!==original.selling.amount||receipt.bookedPKR!==original.selling.baseAmount||cents(receipt.actualPKR)<=0n)throw new Error("Refund requires the complete explicitly allocated original foreign receivable");
 const fee=cents(raw.customerFeeNative),supplierFee=cents(raw.supplierFeeNative);
 if(fee>cents(original.selling.amount)||supplierFee>cents(original.buying.amount))throw new Error("Retained fees cannot exceed their original native sale/cost");
 const price=(side,amount,roe=side.roe)=>foreignLinePricing({currency:side.currency,amount,roe,action:"MULTIPLY"});
 const customerFee=price(original.selling,format(fee)),retainedSupplierCost=price(original.buying,format(supplierFee));
 // Refund cash is separately converted at the explicitly agreed payout rate; fees retain original commercial rates.
 const payout=price(original.selling,format(cents(original.selling.amount)-fee),raw.refundROE);
 for(const quote of [customerFee,retainedSupplierCost,payout])if(cents(quote.amount)>0n&&cents(quote.baseAmount)===0n)throw new Error("A positive native refund or retained fee cannot disappear after PKR rounding");
 const refundBook=cents(original.selling.baseAmount)-cents(customerFee.baseAmount),difference=cents(payout.baseAmount)-refundBook;
 return {version:1,original,receipt:{currency:receipt.currency,nativeAmount:receipt.nativeAmount,bookedPKR:receipt.bookedPKR,actualPKR:receipt.actualPKR},customerFee,retainedSupplierCost,payout,refundBookPKR:format(refundBook),gainPKR:format(difference<0n?-difference:0n),lossPKR:format(difference>0n?difference:0n)};
}
const canonical=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==="object"&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a<b?-1:a>b?1:0)):item);
function readForeignRefundPricing(raw){
 if(!raw||typeof raw!=="object"||Array.isArray(raw)||raw.version!==1)throw new Error("Recorded foreign refund pricing requires review");
 const expected=foreignRefundPricing({original:raw.original,receipt:raw.receipt,customerFeeNative:raw.customerFee?.amount,supplierFeeNative:raw.retainedSupplierCost?.amount,refundROE:raw.payout?.roe});
 if(canonical(raw)!==canonical(expected))throw new Error("Recorded foreign refund evidence does not reconcile");
 return expected;
}
module.exports={foreignRefundPricing,readForeignRefundPricing};
