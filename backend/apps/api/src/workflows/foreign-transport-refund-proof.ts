import {ConflictException} from "@nestjs/common";
import {createHash} from "node:crypto";
import {Prisma} from "@prisma/client";
import {money} from "../finance/money";
import {readForeignLinePricing} from "../../../../packages/config/foreign-pricing.cjs";
import {readForeignRefundPricing} from "../../../../packages/config/foreign-refund-pricing.cjs";
import {foreignTransportRefundInput} from "./foreign-transport-refund-input";
import {foreignTransportRefundSource} from "./foreign-transport-refund-source";
import {foreignTransportRefundLines} from "./foreign-transport-refund-lines";
import {validateTransportOriginals} from "./transport-cancellation-proof";
import type {RefundInvoice} from "./transport-refund-proof";
type RecordWithLines=Prisma.TransportCancellationRecordGetPayload<{include:{lines:{include:{journals:true}}}}>;
const fail=():never=>{throw new ConflictException("Recorded foreign transport refund evidence requires review; do not refund again");};
const canonical=(value:unknown):string=>JSON.stringify(value,(_key,item)=>item&&typeof item==="object"&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a<b?-1:a>b?1:0)):item);
const shape=(rows:{accountId:string;debit?:unknown;credit?:unknown;partyType?:string|null;partyId?:string|null;foreignPricing?:unknown}[])=>rows.map(row=>canonical({accountId:row.accountId,debit:money(row.debit as string??0).toFixed(2),credit:money(row.credit as string??0).toFixed(2),partyType:row.partyType||null,partyId:row.partyId||null,quotation:readForeignLinePricing(row.foreignPricing)})).sort();
export async function readForeignTransportRefund(db:Prisma.TransactionClient,invoice:RefundInvoice,record:RecordWithLines){
 try{
 if(!record.lines.length||record.lines.length!==invoice.bookings.length||record.lines.some(row=>!row.foreignPricing||(!row.foreignAllocationId&&!row.foreignPartialReceiptId))||invoice.bookings.some(row=>row.status!=="CANCELLED")||record.branchId!==invoice.branchId||record.originalFingerprint!==invoice.fingerprint||record.date.toISOString().slice(10)!=="T00:00:00.000Z")return fail();
 const issue=await db.auditLog.findUnique({where:{id:invoice.id}}),proof=await db.auditLog.findUnique({where:{id:record.id}}),after=proof?.after as Record<string,unknown>|null;
 if(issue?.action!=="SUBMIT_TRANSPORT_INVOICE"||(issue.after as {fingerprint?:string}|null)?.fingerprint!==invoice.fingerprint||proof?.action!=="CANCEL_AND_REFUND_FOREIGN_TRANSPORT"||proof.entity!=="TransportInvoice"||proof.entityId!==invoice.id||proof.userId!==record.createdById||after?.version!==3||after.requestHash!==record.requestHash||after.cancellationId!==record.id||after.cancelledAt!==record.date.toISOString())return fail();
 const journals=await db.journalEntry.findMany({where:{module:"transport",sourceId:{in:invoice.bookings.map(row=>row.id)}},include:{lines:{include:{account:true}}},take:301});
 if(journals.length>300)return fail();const originals=journals.filter(row=>["SALE","COST"].includes(row.kind));validateTransportOriginals(invoice,originals);
 const sourceRows=await Promise.all(record.lines.map(async row=>{const booking=invoice.bookings.find(value=>value.id===row.bookingId);if(!booking)return fail();return foreignTransportRefundSource(db,invoice,booking);}));
 const request=foreignTransportRefundInput({date:record.date.toISOString().slice(0,10),reason:record.reason,method:record.method,reviewed:true,supplierCreditReviewed:true,lines:record.lines.map((row,index)=>{const pricing=readForeignRefundPricing(row.foreignPricing);return {bookingId:row.bookingId,reviewToken:sourceRows[index].reviewToken,customerFeeNative:pricing.customerFee.amount,supplierFeeNative:pricing.retainedSupplierCost.amount,refundROE:pricing.payout.roe,...row.differenceAccountId?{differenceAccountId:row.differenceAccountId}:{}};})});
 if(createHash("sha256").update(JSON.stringify({invoiceId:invoice.id,...request})).digest("hex")!==record.requestHash)return fail();
 const linked=record.lines.flatMap(row=>row.journals.map(link=>link.journalId)),receiptJournals=await db.receipt.findMany({where:{id:{in:sourceRows.flatMap(row=>row.receiptIds)},journalId:{in:journals.map(j=>j.id)}},select:{journalId:true}});
 const expectedIds=[...originals.map(row=>row.id),...receiptJournals.map(row=>row.journalId),...linked];
 if(expectedIds.some(id=>!id)||new Set(expectedIds).size!==expectedIds.length||journals.length!==expectedIds.length||journals.some(row=>!expectedIds.includes(row.id)))return fail();
 const codes=["1300","1100","1200","4400","5100","2100"],accounts=await db.chartOfAccount.findMany({where:{OR:[{code:{in:codes}},{id:{in:record.lines.flatMap(row=>row.differenceAccountId?[row.differenceAccountId]:[])}}]}});
 const account=(code:string)=>{const row=accounts.find(row=>row.code===code);if(!row)return fail();return row.id;};
 for(const [index,line] of record.lines.entries()){
  const source=sourceRows[index],pricing=readForeignRefundPricing(line.foreignPricing),booking=invoice.bookings.find(row=>row.id===line.bookingId)!;
  if(line.foreignAllocationId!==source.fullAllocationId||line.foreignPartialReceiptId!==source.partialReceiptId||line.customerId!==booking.customerId||line.supplierId!==booking.supplierId||canonical(pricing.original)!==canonical(source.original)||canonical(pricing.receipt)!==canonical(source.allocatedReceipt)||!line.originalSelling.equals(booking.sellingPrice)||!line.originalCost.equals(booking.cost)||!line.originalPaid.equals(booking.paid)||!line.customerFee.equals(pricing.customerFee.baseAmount)||!line.supplierFee.equals(pricing.retainedSupplierCost.baseAmount)||!line.refundAmount.equals(pricing.refundBookPKR)||canonical(line.receiptIds)!==canonical(source.receiptIds)||record.date<invoice.date||record.date<new Date(source.date))return fail();
  const delta=money(pricing.gainPKR).plus(pricing.lossPKR),difference=line.differenceAccountId?accounts.find(row=>row.id===line.differenceAccountId):null;
  if(delta.greaterThan(0)?!difference||difference.type!==(money(pricing.gainPKR).greaterThan(0)?"REVENUE":"EXPENSE"):line.differenceAccountId!==null)return fail();
  const expected=foreignTransportRefundLines(pricing,{ar:account("1300"),cash:account(record.method==="BANK"?"1200":"1100"),revenue:account("4400"),cogs:account("5100"),ap:account("2100"),difference:line.differenceAccountId??undefined},line.customerId,line.supplierId);
  const roles=["SALE_OFFSET",...line.originalCost.greaterThan(0)?["COST_OFFSET"]:[],"REFUND",...expected.supplierFee.length?["SUPPLIER_FEE"]:[]];
  if(line.journals.length!==roles.length||new Set(line.journals.map(row=>row.role)).size!==roles.length||line.journals.some(row=>!roles.includes(row.role)))return fail();
  for(const link of line.journals){
   const journal=journals.find(row=>row.id===link.journalId);if(!journal||journal.status!=="POSTED"||journal.branchId!==invoice.branchId||journal.sourceId!==booking.id||journal.date.toISOString()!==record.date.toISOString()||journal.reversedOfId)return fail();
   if(link.role.endsWith("OFFSET")){
    const original=originals.find(row=>row.id===link.originalJournalId);if(!original||original.sourceId!==booking.id||original.kind!==(link.role==="SALE_OFFSET"?"SALE":"COST")||journal.kind!=="CANCELLATION"||canonical(shape(original.lines.map(row=>({...row,debit:row.credit,credit:row.debit}))))!==canonical(shape(journal.lines)))return fail();
   }else if(link.originalJournalId||journal.kind!==(link.role==="REFUND"?"CUSTOMER_REFUND":"CANCELLATION_COST")||canonical(shape(journal.lines))!==canonical(shape(link.role==="REFUND"?expected.payout:expected.supplierFee)))return fail();
  }
 }
 return {reason:record.reason,cancelledAt:record.date.toISOString(),settlement:{method:record.method,lines:record.lines.map((line,index)=>{const pricing=readForeignRefundPricing(line.foreignPricing);return {bookingId:line.bookingId,originalPaid:sourceRows[index].allocatedReceipt.actualPKR,customerFee:line.customerFee.toFixed(2),supplierFee:line.supplierFee.toFixed(2),refundAmount:pricing.payout.baseAmount,foreign:{currency:pricing.payout.currency,nativeRefund:pricing.payout.amount,roe:pricing.payout.roe,customerFeeNative:pricing.customerFee.amount}};})}};
 }catch(error){if(error instanceof ConflictException)throw error;return fail();}
}
