import { ConflictException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { foreignOriginalInclude, foreignSourceIdentity, type ForeignOriginalLine } from "./foreign-settlement-sources";
import { readForeignPricing, readForeignLinePricing, type ForeignPricingSnapshot } from "../../../../packages/config/foreign-pricing.cjs";
import { journalForeignSide } from "./journal-quotation";
import { storedPackageFinancials } from "../umrah/stored-package-voucher";
import { assertHotelInvoiceQuotation } from "../reservation/hotel-invoice-quotation";
import { readVisaLineQuotations } from "./visa-line-quotations";
import { readTransportQuotation } from "../workflows/transport-quotation";
import { money } from "./money";

export { foreignOriginalInclude };
const fail = (): never => { throw new ConflictException("Original supplier quotation or payable requires review"); };
export const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a],[b]) => a.localeCompare(b))) : item);
export const journalShape = (lines: {accountId:string;debit:Prisma.Decimal;credit:Prisma.Decimal;partyType?:string|null;partyId?:string|null;foreignPricing?:unknown}[]) => lines.map(l=>canonical({accountId:l.accountId,debit:l.debit.toFixed(2),credit:l.credit.toFixed(2),partyType:l.partyType||null,partyId:l.partyId||null,quote:readForeignLinePricing(l.foreignPricing)})).sort();

/** Rebuild complete original COST journals, including unselected suppliers and quote multiplicity. */
export async function supplierForeignSource(tx: Prisma.TransactionClient, line: ForeignOriginalLine, historical = false) {
 const source=foreignSourceIdentity(line), expected:{amount:Prisma.Decimal;supplierId:string|null;quote:ReturnType<typeof journalForeignSide>|null}[]=[];
 let branchId:string|null=null,reference="",active=false;
 const add=(amount:Prisma.Decimal|string,supplierId:string|null,q?:ForeignPricingSnapshot|null)=>{const value=money(amount);if(value.gt(0))expected.push({amount:value,supplierId,quote:q?journalForeignSide(q.buying)!:null});};
 if(source.field==="ticketSaleId") {const r=await tx.ticketSale.findUniqueOrThrow({where:{id:source.id}});const q=readForeignPricing(r.foreignPricing);branchId=r.branchId;reference=r.ticketNumber||r.id;active=r.status!=="REFUNDED"&&r.status!=="CANCELLED";if(!q||q.buying.baseAmount!==r.cost.toFixed(2))return fail();add(r.cost,r.supplierId,q);}
 else if(source.field==="bookingId") {const r=await tx.umrahBooking.findUniqueOrThrow({where:{id:source.id}}),s=storedPackageFinancials(r.packageComponents);branchId=r.branchId;reference=r.bookingNumber;active=r.status!=="CANCELLED";if(!s||!s.cost.eq(r.cost))return fail();for(const c of s.components)if(c.foreignPricing)for(let i=0;i<c.qty;i++)add(c.buying,c.supplierId??null,c.foreignPricing);else add(c.cost,c.supplierId??null);}
 else if(source.field==="hotelBookingId") {const r=await tx.hotelBooking.findUniqueOrThrow({where:{id:source.id}}),s=await assertHotelInvoiceQuotation(tx,r);branchId=r.branchId;reference=r.bookingNumber;active=!r.cancelledAt;if(!s)return fail();for(const c of s.rows)add(c.nightlyPricing?.quotation.buying.baseAmount??money(c.buyingPerNight).times(c.nights).times(c.rooms),c.supplierId,c.nightlyPricing?.quotation);}
 else if(source.field==="transportBookingId") {const r=await tx.transportBooking.findUniqueOrThrow({where:{id:source.id}}),q=readTransportQuotation(r);branchId=r.branchId;reference=r.bookingNumber;active=r.status!=="CANCELLED";if(!q)return fail();add(r.cost,r.supplierId,q);}
 else {const r=await tx.serviceInvoice.findUniqueOrThrow({where:{id:source.id},include:{lines:true}});branchId=r.branchId;reference=r.invoiceNumber;active=r.status==="POSTED";if(r.kind==="VISA"){const qs=readVisaLineQuotations(r);for(const c of r.lines)add(money(c.unitCost??0).times(c.qty),r.supplierId,qs.get(c.id));}else{const q=readForeignPricing(r.foreignPricing);if(!q||q.buying.baseAmount!==r.cost.toFixed(2))return fail();add(r.cost,r.supplierId,q);}}
 let refundJournalIds:string[]=[];
 if(!active&&historical){
  const correctionKind=source.field==="ticketSaleId"?"ticket":source.field==="hotelBookingId"?"hotel":source.field==="bookingId"?"package":source.field==="serviceInvoiceId"?"invoice":"transport";
  const correctionSource=source.field==="transportBookingId"?(await tx.transportBooking.findUniqueOrThrow({where:{id:source.id}})).invoiceId:source.id;
  const correction=correctionSource?await tx.auditLog.findFirst({where:{entity:"FinanceAction",action:"CANCEL_PARTIAL_INVOICE",entityId:`${correctionKind}:${correctionSource}`},select:{id:true}}):null;
  if(correction){
   const {readFinancialAction}=await import("./financial-action-proof");const saved=await readFinancialAction(tx,correction.id);
   if(saved.data.branchId!==branchId||saved.data.evidence.kind!==correctionKind||saved.data.evidence.sourceId!==correctionSource||!Array.isArray(saved.data.evidence.unitIds)||!saved.data.evidence.unitIds.includes(source.id))return fail();
   refundJournalIds=saved.data.journals.map(j=>j.id);
  }else if(source.field==="transportBookingId"){
   const booking=await tx.transportBooking.findUniqueOrThrow({where:{id:source.id}});if(!booking.invoiceId)return fail();
   const invoice=await tx.transportInvoice.findUniqueOrThrow({where:{id:booking.invoiceId},include:{bookings:true}}),record=await tx.transportCancellationRecord.findUnique({where:{invoiceId:invoice.id},include:{lines:{include:{journals:true}}}});if(!record)return fail();
   const {readForeignTransportRefund}=await import("../workflows/foreign-transport-refund-proof");await readForeignTransportRefund(tx,invoice,record);refundJournalIds=record.lines.flatMap(l=>l.journals.map(j=>j.journalId));
  }else{
   const refund=await tx.invoiceForeignRefund.findFirst({where:{snapshot:{path:["id"],equals:source.id}},include:{journals:true}});if(!refund)return fail();
   const {readInvoiceForeignRefund}=await import("../workflows/foreign-invoice-refunds");await readInvoiceForeignRefund(tx,refund.id);refundJournalIds=refund.journals.map(j=>j.journalId);
  }
  active=true;
 }
 if(!active||!branchId||branchId!==line.journal.branchId||expected.some(r=>!r.supplierId))return fail();
 const [ap,cogs]=await Promise.all([tx.chartOfAccount.findUnique({where:{code:"2100"}}),tx.chartOfAccount.findUnique({where:{code:"5100"}})]);if(!ap||!cogs||ap.type!=="LIABILITY"||cogs.type!=="EXPENSE")return fail();
 const journals=await tx.journalEntry.findMany({where:{sourceId:source.id,module:{in:source.field==="ticketSaleId"?["ticket","tickets"]:source.field==="hotelBookingId"?["hotel","reservation"]:[line.journal.module!]}},include:{lines:true}});
 const costs=journals.filter(j=>j.kind==="COST");if(costs.length!==1||costs[0].id!==line.journalId||costs[0].status!=="POSTED"||journals.some(j=>(!["COST","SALE","RECEIPT"].includes(j.kind)&&!refundJournalIds.includes(j.id))||j.status!=="POSTED"))return fail();
 const anticipated=expected.flatMap(r=>[{accountId:cogs.id,debit:r.amount,credit:new Prisma.Decimal(0),partyType:null,partyId:null,foreignPricing:r.quote},{accountId:ap.id,debit:new Prisma.Decimal(0),credit:r.amount,partyType:"supplier",partyId:r.supplierId,foreignPricing:r.quote}]);
 if(canonical(journalShape(costs[0].lines))!==canonical(journalShape(anticipated)))return fail();
 return {...source,branchId,reference,date:costs[0].date.toISOString()};
}
export const supplierReviewToken=(line:ForeignOriginalLine,source:Awaited<ReturnType<typeof supplierForeignSource>>)=>createHash("sha256").update(canonical({id:line.id,journalId:line.journalId,source:source.key,date:source.date,branchId:source.branchId,supplierId:line.partyId,quotation:readForeignLinePricing(line.foreignPricing)})).digest("hex");
