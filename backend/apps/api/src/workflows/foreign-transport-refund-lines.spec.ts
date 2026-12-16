import assert from "node:assert/strict";
import test from "node:test";
import {Prisma} from "@prisma/client";
import {foreignPricing,readForeignLinePricing} from "../../../../packages/config/foreign-pricing.cjs";
import {foreignRefundPricing} from "../../../../packages/config/foreign-refund-pricing.cjs";
import {foreignTransportRefundLines} from "./foreign-transport-refund-lines";
const accounts={ar:"ar",cash:"cash",revenue:"revenue",cogs:"cogs",ap:"ap",difference:"difference"};
test("foreign payout preserves balanced nominal receivable even when remaining book cents do not form a valid inverse quote",()=>{
 const pricing=foreignRefundPricing({original:foreignPricing({buying:{currency:"SAR",amount:"0",roe:"1"},selling:{currency:"USD",amount:"0.02",roe:"1.5"}}),receipt:{currency:"USD",nativeAmount:"0.02",bookedPKR:"0.03",actualPKR:"0.03"},customerFeeNative:"0.01",supplierFeeNative:"0.00",refundROE:"1.5"});
 const rows=foreignTransportRefundLines(pricing,accounts,"customer",null).payout;
 assert.equal(rows.reduce((sum,row)=>sum.plus(row.debit??0).minus(row.credit??0),new Prisma.Decimal(0)).toFixed(2),"0.00");assert.equal(rows.length,4);
 for(const row of rows)if(row.foreignPricing){const quote=readForeignLinePricing(row.foreignPricing)!;assert.equal(quote.baseAmount,new Prisma.Decimal(row.debit??0).plus(row.credit??0).toFixed(2));}
 assert.equal(readForeignLinePricing(rows.find(row=>row.accountId==="ar")?.foreignPricing)?.amount,"0.02");
 assert.equal(readForeignLinePricing(rows.find(row=>row.accountId==="cash")?.foreignPricing)?.amount,"0.01");
 assert.throws(()=>foreignTransportRefundLines(pricing,{...accounts,difference:undefined},"customer",null));
});
