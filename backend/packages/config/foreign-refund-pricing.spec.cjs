"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {foreignPricing}=require("./foreign-pricing.cjs"),{foreignRefundPricing,readForeignRefundPricing}=require("./foreign-refund-pricing.cjs");
const input=()=>({original:foreignPricing({buying:{currency:"SAR",amount:"10",roe:"75"},selling:{currency:"USD",amount:"100",roe:"125"}}),receipt:{currency:"USD",nativeAmount:"100.00",bookedPKR:"12500.00",actualPKR:"15000.00"},customerFeeNative:"10.00",supplierFeeNative:"2.00",refundROE:"150"});
test("foreign refund preserves booked receivable, explicit native fees and separately agreed actual payout",()=>{
 const row=foreignRefundPricing(input()); assert.equal(row.customerFee.baseAmount,"1250.00");assert.equal(row.retainedSupplierCost.baseAmount,"150.00");assert.equal(row.payout.amount,"90.00");assert.equal(row.payout.baseAmount,"13500.00");assert.equal(row.refundBookPKR,"11250.00");assert.equal(row.lossPKR,"2250.00");assert.equal(row.gainPKR,"0.00");
 const gain=foreignRefundPricing({...input(),refundROE:"100"});assert.equal(gain.payout.baseAmount,"9000.00");assert.equal(gain.gainPKR,"2250.00");
});
test("small original rounding does not invent a native quote from remaining booked PKR",()=>{
 const row=foreignRefundPricing({...input(),original:foreignPricing({buying:{currency:"SAR",amount:"0",roe:"1"},selling:{currency:"USD",amount:"0.02",roe:"1.5"}}),receipt:{currency:"USD",nativeAmount:"0.02",bookedPKR:"0.03",actualPKR:"0.03"},customerFeeNative:"0.01",supplierFeeNative:"0.00",refundROE:"1.5"});
 assert.equal(row.customerFee.baseAmount,"0.02");assert.equal(row.refundBookPKR,"0.01");assert.equal(row.payout.baseAmount,"0.02");assert.equal(row.lossPKR,"0.01");
});
test("full retained fee records zero payout and rejects partial or forged original allocations",()=>{
 const original=input();const all=foreignRefundPricing({...original,customerFeeNative:"100.00"});assert.equal(all.payout.baseAmount,"0.00");assert.equal(all.refundBookPKR,"0.00");
 for(const raw of [{...original,customerFeeNative:"100.01"},{...original,supplierFeeNative:"10.01"},{...original,receipt:{...original.receipt,nativeAmount:"99.00"}},{...original,receipt:{...original.receipt,bookedPKR:"15000.00"}},{...original,refundROE:"0"}])assert.throws(()=>foreignRefundPricing(raw));
});

test("recorded refund quote reader rejects changed native, actual cash and booked evidence",()=>{
 const row=foreignRefundPricing(input());assert.deepEqual(readForeignRefundPricing(row),row);
 for(const changed of [{...row,lossPKR:"0.00"},{...row,payout:{...row.payout,amount:"91.00"}},{...row,receipt:{...row.receipt,bookedPKR:"15000.00"}},{...row,extra:true}])assert.throws(()=>readForeignRefundPricing(changed));
});
