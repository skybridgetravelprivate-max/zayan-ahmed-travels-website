import {foreignRefundReceiptEvidence} from "./foreign-refund-receipt-evidence";
import {foreignOriginalInclude} from "../finance/foreign-settlement-sources";
import {canonical} from "../finance/supplier-foreign-source";
import {journalForeignSide} from "../finance/journal-quotation";
import {ConflictException} from "@nestjs/common";
import {createHash} from "node:crypto";
import {Prisma,type TransportBooking,type TransportInvoice} from "@prisma/client";
import {readTransportQuotation} from "./transport-quotation";
import {readForeignSettlement} from "../finance/foreign-settlement-proof";
const fail=():never=>{throw new ConflictException("Review the complete original quoted transport receipt before refunding");};
/** Original native balance is obtained from its recorded allocation; never reconstructed from PKR paid. */
export async function foreignTransportRefundSource(db:Prisma.TransactionClient,invoice:Pick<TransportInvoice,"id"|"branchId"|"fingerprint">,booking:TransportBooking){
 const original=readTransportQuotation(booking);
 if(!original||booking.invoiceId!==invoice.id||booking.branchId!==invoice.branchId||!booking.customerId||!booking.paid.equals(booking.sellingPrice)||booking.paymentStatus!=="PAID")return fail();
 const partial=await db.foreignPartialReceipt.findFirst({where:{receipt:{transportBookingId:booking.id}}});
 if(partial){
  const line=await db.journalLine.findUniqueOrThrow({where:{id:partial.originalJournalLineId},include:foreignOriginalInclude});
  if(line.journal.module!=="transport"||line.journal.sourceId!==booking.id||line.journal.kind!=="SALE"||line.account.code!=="1300"||line.partyType!=="customer"||line.partyId!==booking.customerId||canonical(line.foreignPricing)!==canonical(journalForeignSide(original.selling)))return fail();
  const bundle=await foreignRefundReceiptEvidence(db,line,"transportBookingId",booking.id);
  const allReceipts=await db.receipt.findMany({where:{transportBookingId:booking.id},select:{id:true,amount:true}});
  if(allReceipts.length!==bundle.receiptIds.length||allReceipts.some(r=>!bundle.receiptIds.includes(r.id))||!allReceipts.reduce((s,r)=>s.plus(r.amount),new Prisma.Decimal(0)).eq(booking.paid))return fail();
  const evidence={invoiceId:invoice.id,fingerprint:invoice.fingerprint,branchId:invoice.branchId,bookingId:booking.id,customerId:booking.customerId,supplierId:booking.supplierId,original,receiptId:bundle.receiptIds.at(-1)!,allocationId:bundle.allocationId,partialReceiptId:bundle.partialReceiptId,partialReceiptIds:bundle.partialReceiptIds,receiptIds:bundle.receiptIds,allocatedReceipt:bundle.receipt,date:bundle.receiptDate};
  return {...evidence,fullAllocationId:null,reviewToken:createHash("sha256").update(JSON.stringify(evidence)).digest("hex")};
 }
 const receipts=await db.receipt.findMany({where:{transportBookingId:booking.id},take:2});
 if(receipts.length!==1||!receipts[0].amount.equals(booking.sellingPrice))return fail();
 const receipt=receipts[0];
 await db.$queryRaw`SELECT id FROM "Receipt" WHERE id=${receipt.id} FOR SHARE`;
 const allocations=await db.foreignSettlementAllocation.findMany({where:{receiptId:receipt.id},take:2});
 if(allocations.length!==1)return fail();
 const allocation=allocations[0],settlement=await readForeignSettlement(db,allocation.settlementId),paid=settlement.allocations.find(row=>row.receiptId===receipt.id);
 if(!paid||paid.source!=="transportBookingId"||settlement.currency!==original.selling.currency||paid.nativeAmount!==original.selling.amount||paid.bookedPKR!==original.selling.baseAmount)return fail();
 const allocatedReceipt={currency:settlement.currency,nativeAmount:paid.nativeAmount,bookedPKR:paid.bookedPKR,actualPKR:paid.receivedPKR};
 const evidence={invoiceId:invoice.id,fingerprint:invoice.fingerprint,branchId:invoice.branchId,bookingId:booking.id,customerId:booking.customerId,supplierId:booking.supplierId,original,receiptId:receipt.id,allocationId:allocation.id,allocatedReceipt,date:receipt.date.toISOString()};
 const reviewToken=createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
 return {...evidence,receiptIds:[receipt.id],fullAllocationId:allocation.id,partialReceiptId:null,reviewToken};
}
