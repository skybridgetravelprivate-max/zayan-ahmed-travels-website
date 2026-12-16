import {BadRequestException} from "@nestjs/common";
import {foreignSettlementDay,foreignSettlementReference} from "../finance/foreign-settlement-input";
import {money} from "../finance/money";
import {foreignLinePricing} from "../../../../packages/config/foreign-pricing.cjs";
export function foreignTransportRefundInput(raw:unknown){
 const object=(value:unknown,fields:string[])=>{if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(key=>!fields.includes(key)))throw new BadRequestException("Invalid reviewed foreign transport refund fields");return value as Record<string,unknown>;};
 const value=object(raw,["date","reason","method","reviewed","supplierCreditReviewed","lines"]);
 if(value.reviewed!==true||value.supplierCreditReviewed!==true||typeof value.reason!=="string"||!value.reason.trim()||value.reason.length>1000||value.reason.includes("\0")||!["CASH","BANK"].includes(String(value.method))||!Array.isArray(value.lines)||!value.lines.length||value.lines.length>25)throw new BadRequestException("Review the complete invoice refund, retained supplier costs and explicit cash/bank method");
 const date=foreignSettlementDay(value.date);
 if(date>new Date().toISOString().slice(0,10))throw new BadRequestException("Refund accounting date cannot be in the future");
 const amount=(raw:unknown)=>{if(typeof raw!=="string")throw new BadRequestException("Enter reviewed native fees as exact decimal strings");return money(raw).toFixed(2);};
 const lines=value.lines.map(raw=>{const row=object(raw,["bookingId","reviewToken","customerFeeNative","supplierFeeNative","refundROE","differenceAccountId"]);
 if(typeof row.reviewToken!=="string"||!/^[a-f0-9]{64}$/.test(row.reviewToken))throw new BadRequestException("Refresh and review the original allocated receipt");
 let refundROE:string;try{refundROE=foreignLinePricing({currency:"USD",amount:"1",roe:row.refundROE,action:"MULTIPLY"}).roe;}catch{throw new BadRequestException("Enter the explicitly agreed PKR refund ROE");}
 return {bookingId:foreignSettlementReference(row.bookingId),reviewToken:row.reviewToken,customerFeeNative:amount(row.customerFeeNative),supplierFeeNative:amount(row.supplierFeeNative),refundROE,differenceAccountId:row.differenceAccountId===undefined?null:foreignSettlementReference(row.differenceAccountId)};
 }).sort((a,b)=>a.bookingId<b.bookingId?-1:a.bookingId>b.bookingId?1:0);
 if(new Set(lines.map(row=>row.bookingId)).size!==lines.length)throw new BadRequestException("Review each transport trip once");
 return {date,reason:value.reason.trim(),method:value.method as "CASH"|"BANK",lines};
}
