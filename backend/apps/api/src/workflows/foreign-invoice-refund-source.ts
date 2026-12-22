import {foreignRefundReceiptEvidence} from "./foreign-refund-receipt-evidence";
import {ConflictException,NotFoundException} from "@nestjs/common";
import {Prisma} from "@prisma/client";
import {createHash} from "node:crypto";
import type {AuthUser} from "../auth/auth.types";
import type {ReceiptOperations} from "../finance/receipt-operations";
import {readForeignSettlementSource,foreignOriginalInclude} from "../finance/foreign-settlement-sources";
import {supplierForeignSource,canonical} from "../finance/supplier-foreign-source";
import {readForeignPricing,type ForeignPricingSnapshot} from "../../../../packages/config/foreign-pricing.cjs";
import {journalForeignSide} from "../finance/journal-quotation";
import {storedPackageFinancials} from "../umrah/stored-package-voucher";
import {pendingPackageVisaReversal,type PackageVisaReversalEvidence} from "../umrah/package-reversal-eligibility";
import {pendingPackageOperationalReversal,type PackageOperationalEvidence} from "../umrah/package-operational-reversal";
import {assertHotelInvoiceQuotation} from "../reservation/hotel-invoice-quotation";
import {readVisaLineQuotations} from "../finance/visa-line-quotations";
import {assertPeopleLinksInBranch} from "../auth/record-scope";
import {lockTicketRefundGroup,assertTicketRefundGroup} from "./group-ticket-refund";

export const refundSources={ticket:{field:"ticketSaleId",table:"TicketSale",modules:["ticket","tickets"],revenue:"4200"},hotel:{field:"hotelBookingId",table:"HotelBooking",modules:["hotel","reservation"],revenue:"4300"},package:{field:"bookingId",table:"UmrahBooking",modules:["umrah"],revenue:"4100"},invoice:{field:"serviceInvoiceId",table:"ServiceInvoice",modules:["service","visa"],revenue:"4600"}} as const;
export type RefundSource=keyof typeof refundSources;
const fail=():never=>{throw new ConflictException("Review the complete original quoted invoice, receipts and supplier credits");};

/** Reconstruct commercial units, then consume exact original AR/AP quote multisets. */
export async function foreignInvoiceRefundSource(tx:Prisma.TransactionClient,receipts:ReceiptOperations,user:AuthUser,kind:RefundSource,id:string){
 const definition=refundSources[kind];if(!definition)throw new NotFoundException("Refund invoice family unavailable");
 const lockedGroup=kind==="ticket"?await lockTicketRefundGroup(tx,id):null;
 await tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(`"${definition.table}"`)} WHERE id=${id} FOR UPDATE`);
 let customerId:string|null=null,branchId:string|null=null,reference="",active=false,revenue:string=definition.revenue;
 let packageVisas:PackageVisaReversalEvidence[]=[];
 let packageOperations:PackageOperationalEvidence[]=[];
 const components:{original:ForeignPricingSnapshot;supplierId:string|null}[]=[];
 const add=(q:ForeignPricingSnapshot|null|undefined,supplierId:string|null)=>{if(!q||q.selling.currency==="PKR"||new Prisma.Decimal(q.selling.amount).lte(0)||new Prisma.Decimal(q.selling.baseAmount).lte(0))return fail();components.push({original:q,supplierId});};
 if(kind==="ticket"){const r=await tx.ticketSale.findUniqueOrThrow({where:{id}});customerId=r.customerId;branchId=r.branchId;reference=r.ticketNumber||r.id;active=["BOOKED","ISSUED"].includes(r.status);add(readForeignPricing(r.foreignPricing),r.supplierId);await assertTicketRefundGroup(tx,r,lockedGroup);}
 else if(kind==="hotel"){const r=await tx.hotelBooking.findUniqueOrThrow({where:{id}}),q=await assertHotelInvoiceQuotation(tx,r);customerId=r.customerId;branchId=r.branchId;reference=r.bookingNumber;active=!r.cancelledAt&&r.status!=="CANCELLED";if(!q)return fail();for(const row of q.rows)add(row.nightlyPricing?.quotation,row.supplierId);}
 else if(kind==="package"){const r=await tx.umrahBooking.findUniqueOrThrow({where:{id}}),q=storedPackageFinancials(r.packageComponents);customerId=r.customerId;branchId=r.branchId;reference=r.bookingNumber;active=r.status!=="CANCELLED";if(!q||r.groupId)return fail();packageVisas=await pendingPackageVisaReversal(tx,id);packageOperations=await pendingPackageOperationalReversal(tx,id);for(const c of q.components)for(let i=0;i<c.qty;i++)add(c.foreignPricing,c.supplierId??null);}
 else {const r=await tx.serviceInvoice.findUniqueOrThrow({where:{id},include:{lines:true}});customerId=r.customerId;branchId=r.branchId;reference=r.invoiceNumber;active=r.status==="POSTED";if(r.kind==="VISA"){revenue="4500";const qs=readVisaLineQuotations(r);for(const l of r.lines){if(l.visaApplicationId)return fail();add(qs.get(l.id),r.supplierId);}}else add(readForeignPricing(r.foreignPricing),r.supplierId);}
 if(kind==="hotel"&&await tx.hotelStayRoom.findFirst({where:{segment:{bookingId:id},OR:[{checkinAt:{not:null}},{status:{in:["CHECKED_IN","CHECKED_OUT"]}}]},select:{id:true}}))return fail();
 if(!customerId||!branchId||!active||!components.length||components.length>100)return fail();await assertPeopleLinksInBranch(tx,{customerId},branchId);
 if((kind==="ticket"||kind==="hotel")&&await tx.packageComponentLink.findFirst({where:kind==="ticket"?{ticketSaleId:id}:{hotelBookingId:id},select:{id:true}}))return fail();
 const originals=await tx.journalEntry.findMany({where:{sourceId:id,module:{in:[...definition.modules]},kind:{in:["SALE","COST"]}},include:{lines:{include:foreignOriginalInclude}}});
 const sale=originals.find(j=>j.kind==="SALE"),cost=originals.find(j=>j.kind==="COST");if(!sale||originals.filter(j=>j.kind==="SALE").length!==1||originals.filter(j=>j.kind==="COST").length>1)return fail();
 const arLines=sale.lines.filter(l=>l.account.code==="1300"&&l.partyType==="customer"&&l.partyId===customerId);
 if(!arLines.length)return fail();
 const checked=await readForeignSettlementSource(tx,receipts,user,arLines[0],true);if(!checked.paid.eq(checked.net))return fail();
 if(cost){const ap=cost.lines.find(l=>l.account.code==="2100");if(!ap)return fail();await supplierForeignSource(tx,ap);}
 const availableAR=[...arLines].sort((a,b)=>a.id.localeCompare(b.id)),availableAP=[...(cost?.lines.filter(l=>l.account.code==="2100")||[])].sort((a,b)=>a.id.localeCompare(b.id));
 const sources=[];const receiptIds=new Set<string>(),verifiedSettlements=new Set<string>();
 for(const component of components){
  const selling=journalForeignSide(component.original.selling)!,buying=journalForeignSide(component.original.buying)!;
  const ai=availableAR.findIndex(l=>canonical(l.foreignPricing)===canonical(selling));if(ai<0)return fail();const originalLine=availableAR.splice(ai,1)[0];
  const evidenceReceipt=await foreignRefundReceiptEvidence(tx,originalLine,definition.field,id,verifiedSettlements); for(const receiptId of evidenceReceipt.receiptIds)receiptIds.add(receiptId);
  let costLineId:string|null=null;if(new Prisma.Decimal(component.original.buying.baseAmount).gt(0)){const ci=availableAP.findIndex(l=>l.partyId===component.supplierId&&canonical(l.foreignPricing)===canonical(buying));if(ci<0)return fail();costLineId=availableAP.splice(ci,1)[0].id;}
  const receipt=evidenceReceipt.receipt;
  // Unit cash may round to zero in a large multi-line settlement; reject only this unsupported zero-cash unit.
  if(new Prisma.Decimal(receipt.actualPKR).lte(0))return fail();
  const evidence={allocationId:evidenceReceipt.allocationId,...(evidenceReceipt.partialReceiptId?{partialReceiptId:evidenceReceipt.partialReceiptId,partialReceiptIds:evidenceReceipt.partialReceiptIds}:{}),originalLineId:originalLine.id,costLineId,original:component.original,supplierId:component.supplierId,receipt,receiptDate:evidenceReceipt.receiptDate};sources.push({...evidence,reviewToken:createHash("sha256").update(canonical({kind,id,customerId,branchId,...evidence,...(packageVisas.length?{packageVisas}:{}),...(packageOperations.length?{packageOperations}:{})})).digest("hex")});
 }
 if(availableAR.length||availableAP.length)return fail();
 const remaining=await tx.journalEntry.findMany({where:{sourceId:id,module:{in:[...definition.modules]}},select:{id:true,kind:true}}),receiptsRows=await tx.receipt.findMany({where:{id:{in:[...receiptIds]}},select:{journalId:true}}),known=new Set([...originals.map(j=>j.id),...receiptsRows.map(r=>r.journalId)]);
 if(remaining.some(j=>!known.has(j.id)))return fail();
 return {kind,id,field:definition.field,customerId,branchId,reference,revenue,module:sale.module!,date:sale.date.toISOString(),sources,originals};
}
