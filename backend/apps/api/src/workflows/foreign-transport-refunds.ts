import {BadRequestException,ConflictException,ForbiddenException,NotFoundException,ServiceUnavailableException} from "@nestjs/common";
import {createHash} from "node:crypto";
import {Prisma} from "@prisma/client";
import type {PrismaService} from "../common/prisma.service";
import type {AccountingService,JournalLineInput} from "../finance/accounting.service";
import type {AuditService} from "../common/audit.service";
import type {AuthUser} from "../auth/auth.types";
import {submissionId} from "../common/submission-id";
import {assertBranch,assertPeopleLinksInBranch} from "../auth/record-scope";
import {assertBaseCurrency} from "../finance/base-currency";
import {money} from "../finance/money";
import {foreignSettlementReference} from "../finance/foreign-settlement-input";
import {foreignRefundPricing} from "../../../../packages/config/foreign-refund-pricing.cjs";
import {foreignTransportRefundInput} from "./foreign-transport-refund-input";
import {foreignTransportRefundSource} from "./foreign-transport-refund-source";
import {foreignTransportRefundLines} from "./foreign-transport-refund-lines";
import {readForeignTransportRefund} from "./foreign-transport-refund-proof";
import {transportInvoiceDetails} from "./transport-invoices";
import {validateTransportOriginals} from "./transport-cancellation-proof";
const authority=(user:AuthUser)=>{if(!user.isSuperAdmin)throw new ForbiddenException("Global finance authorization is required for quoted transport refunds");};
const identity=(user:AuthUser,invoiceId:string,key:unknown)=>"ftrc_"+submissionId("foreign-transport-refund",[user.id,invoiceId],key).split(":")[1];
export class ForeignTransportRefunds{
 constructor(private db:PrismaService,private accounting:AccountingService,private audit:AuditService){}
 private async load(tx:Prisma.TransactionClient,user:AuthUser,invoiceId:string){
  await tx.$queryRaw`SELECT id FROM "TransportInvoice" WHERE id=${invoiceId} FOR UPDATE`;
  const invoice=await tx.transportInvoice.findUnique({where:{id:invoiceId},include:{bookings:{orderBy:{id:"asc"}}}});
  if(!invoice)throw new NotFoundException("Transport invoice unavailable");assertBranch(user,invoice.branchId);
  if(!invoice.bookings.length||invoice.bookings.length>25)throw new ConflictException("Review transport invoice trips");
  await tx.$queryRaw`SELECT id FROM "TransportBooking" WHERE "invoiceId"=${invoiceId} ORDER BY id FOR UPDATE`;
  // Serialize with ordinary receipts after acquiring all source locks in their canonical order.
  for(const customerId of [...new Set(invoice.bookings.map(row=>row.customerId).filter((id):id is string=>!!id))].sort()){
   const scope=`customer:${customerId}`;await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope},1))::text`;
  }
  for(const row of invoice.bookings)await assertPeopleLinksInBranch(tx,row,invoice.branchId);
  return tx.transportInvoice.findUniqueOrThrow({where:{id:invoiceId},include:{bookings:{orderBy:{id:"asc"}}}});
 }
 private async sources(tx:Prisma.TransactionClient,invoice:Awaited<ReturnType<ForeignTransportRefunds["load"]>>){
  if(invoice.bookings.some(row=>!["RESERVED","CONFIRMED"].includes(row.status.toUpperCase())))throw new ConflictException("Only complete, unstarted quoted transport invoices can be refunded here");
  const journals=await tx.journalEntry.findMany({where:{module:"transport",sourceId:{in:invoice.bookings.map(row=>row.id)}},include:{lines:{include:{account:true}}},take:101});
  const originals=journals.filter(row=>["SALE","COST"].includes(row.kind));validateTransportOriginals(invoice,originals);
  const sources=[];for(const booking of invoice.bookings)sources.push(await foreignTransportRefundSource(tx,invoice,booking));
  const receipts=await tx.receipt.findMany({where:{id:{in:sources.flatMap(row=>row.receiptIds)},journalId:{in:journals.map(j=>j.id)}},select:{journalId:true}}),known=[...originals.map(row=>row.id),...receipts.map(row=>row.journalId)];
  if(journals.length!==known.length||journals.some(row=>!known.includes(row.id)))throw new ConflictException("Review unexpected transport adjustments before refunding");
  return {sources,originals};
 }
 async preview(user:AuthUser,rawInvoiceId:string){
  authority(user);const invoiceId=foreignSettlementReference(rawInvoiceId);
  return this.db.$transaction(async tx=>{const invoice=await this.load(tx,user,invoiceId);if(await tx.transportCancellationRecord.findUnique({where:{invoiceId}}))throw new ConflictException("Transport cancellation is already recorded");const {sources}=await this.sources(tx,invoice);return {invoiceId,invoiceNumber:invoice.invoiceNumber,branchId:invoice.branchId,invoiceDate:invoice.date.toISOString(),rows:sources.map(source=>({bookingId:source.bookingId,original:source.original,receipt:source.allocatedReceipt,receiptDate:source.date,reviewToken:source.reviewToken}))};},{maxWait:10000,timeout:60000});
 }
 async recover(user:AuthUser,rawInvoiceId:string,key:unknown){
  authority(user);const invoiceId=foreignSettlementReference(rawInvoiceId),id=identity(user,invoiceId,key);
  return this.db.$transaction(async tx=>{const invoice=await this.load(tx,user,invoiceId),record=await tx.transportCancellationRecord.findUnique({where:{id},include:{lines:{include:{journals:true}}}});if(!record||record.invoiceId!==invoiceId||record.createdById!==user.id)throw new NotFoundException("Quoted transport refund is not confirmed");await readForeignTransportRefund(tx,invoice,record);return transportInvoiceDetails(tx as PrismaService,user,invoiceId);},{maxWait:10000,timeout:60000});
 }
 async post(user:AuthUser,rawInvoiceId:string,raw:unknown,key:unknown){
  authority(user);for(const flag of [process.env.BUSINESS_WRITES_DISABLED,process.env.RECEIPT_WRITES_DISABLED])if(flag&&flag!=="false")throw new ServiceUnavailableException("Financial writes are temporarily disabled");
  const invoiceId=foreignSettlementReference(rawInvoiceId),input=foreignTransportRefundInput(raw),id=identity(user,invoiceId,key),requestHash=createHash("sha256").update(JSON.stringify({invoiceId,...input})).digest("hex");
  return this.db.$transaction(async tx=>{
   await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id},35))::text`;
   const invoice=await this.load(tx,user,invoiceId),saved=await tx.transportCancellationRecord.findUnique({where:{invoiceId},include:{lines:{include:{journals:true}}}});
   if(saved){if(saved.id!==id||saved.createdById!==user.id||saved.requestHash!==requestHash)throw new ConflictException("Refund exists or reviewed input changed; recover the saved result");await readForeignTransportRefund(tx,invoice,saved);return transportInvoiceDetails(tx as PrismaService,user,invoiceId);}
   const {sources,originals}=await this.sources(tx,invoice);
   if(input.lines.length!==sources.length||input.lines.some(row=>!sources.some(source=>source.bookingId===row.bookingId)))throw new BadRequestException("Review exactly the current invoice trips");
   const date=new Date(input.date+"T00:00:00.000Z");if(date<invoice.date||sources.some(source=>date<new Date(source.date)))throw new BadRequestException("Refund accounting date cannot precede its invoice or allocated receipt");
   await assertBaseCurrency(tx,{currency:"PKR"});
   await tx.$queryRaw`SELECT id FROM "Branch" WHERE id=${invoice.branchId} FOR SHARE`;if((await tx.branch.findUnique({where:{id:invoice.branchId}}))?.status!=="ACTIVE")throw new ConflictException("Refund branch is unavailable");
   const customerIds=[...new Set(sources.map(row=>row.customerId))],supplierIds=[...new Set(sources.flatMap(row=>row.supplierId?[row.supplierId]:[]))];
   await tx.$queryRaw(Prisma.sql`SELECT id FROM "Customer" WHERE id IN (${Prisma.join(customerIds)}) ORDER BY id FOR SHARE`);
   if(supplierIds.length)await tx.$queryRaw(Prisma.sql`SELECT id FROM "Supplier" WHERE id IN (${Prisma.join(supplierIds)}) ORDER BY id FOR SHARE`);
   if((await tx.customer.findMany({where:{id:{in:customerIds}}})).some(row=>row.deletedAt)||(await tx.supplier.findMany({where:{id:{in:supplierIds}}})).some(row=>row.deletedAt||row.status!=="ACTIVE"))throw new ConflictException("Refund party is unavailable");
   const account=async(code:string)=>{const row=await this.accounting.accountByCode(code,tx),types:Record<string,string>={"1300":"ASSET","1100":"ASSET","1200":"ASSET","4400":"REVENUE","5100":"EXPENSE","2100":"LIABILITY"};if(row.type!==types[code])throw new BadRequestException("Refund ledger classification requires review");return row.id;};
   const accounts={ar:await account("1300"),cash:await account(input.method==="BANK"?"1200":"1100"),revenue:await account("4400"),cogs:await account("5100"),ap:await account("2100")};
   const ids=[...Object.values(accounts),...input.lines.flatMap(row=>row.differenceAccountId?[row.differenceAccountId]:[])].sort();await tx.$queryRaw(Prisma.sql`SELECT id FROM "ChartOfAccount" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`);
   const prepared=[];
   for(const row of input.lines){const source=sources.find(value=>value.bookingId===row.bookingId)!;if(row.reviewToken!==source.reviewToken)throw new ConflictException("Original receipt review changed; no refund was recorded");let pricing:ReturnType<typeof foreignRefundPricing>;try{pricing=foreignRefundPricing({original:source.original,receipt:source.allocatedReceipt,customerFeeNative:row.customerFeeNative,supplierFeeNative:row.supplierFeeNative,refundROE:row.refundROE});}catch(error){throw new BadRequestException(error instanceof Error?error.message:"Reviewed native refund pricing is invalid");}const delta=money(pricing.gainPKR).plus(pricing.lossPKR),difference=row.differenceAccountId?await tx.chartOfAccount.findUnique({where:{id:row.differenceAccountId}}):null;if(delta.greaterThan(0)?!difference||difference.status!=="ACTIVE"||!difference.isPosting||difference.type!==(money(pricing.gainPKR).greaterThan(0)?"REVENUE":"EXPENSE"):row.differenceAccountId!==null)throw new BadRequestException("Select exactly the required active posting settlement-difference ledger");prepared.push({row,source,pricing,lines:foreignTransportRefundLines(pricing,{...accounts,difference:row.differenceAccountId??undefined},source.customerId,source.supplierId)});}
   await tx.transportCancellationRecord.create({data:{id,invoiceId,branchId:invoice.branchId,createdById:user.id,date,reason:input.reason,method:input.method,requestHash,originalFingerprint:invoice.fingerprint}});
   for(const [index,item] of prepared.entries()){
    const lineId=`${id}_${index}`,booking=invoice.bookings.find(row=>row.id===item.row.bookingId)!;
    await tx.transportCancellationLine.create({data:{id:lineId,cancellationId:id,bookingId:booking.id,customerId:item.source.customerId,supplierId:item.source.supplierId,originalSelling:booking.sellingPrice,originalCost:booking.cost,originalPaid:booking.paid,customerFee:item.pricing.customerFee.baseAmount,supplierFee:item.pricing.retainedSupplierCost.baseAmount,refundAmount:item.pricing.refundBookPKR,receiptIds:item.source.receiptIds,foreignAllocationId:item.source.fullAllocationId,foreignPartialReceiptId:item.source.partialReceiptId,foreignPricing:item.pricing as unknown as Prisma.InputJsonValue,differenceAccountId:item.row.differenceAccountId}});
    const post=async(role:string,kind:string,lines:JournalLineInput[],originalJournalId?:string)=>{const journal=await this.accounting.postJournal({db:tx,userId:user.id,date,kind,module:"transport",sourceId:booking.id,branchId:invoice.branchId,memo:`Quoted transport refund ${invoice.invoiceNumber}: ${role}`,lines});await tx.transportCancellationJournalLink.create({data:{lineId,role,journalId:journal.id,originalJournalId}});};
    for(const original of originals.filter(row=>row.sourceId===booking.id))await post(original.kind==="SALE"?"SALE_OFFSET":"COST_OFFSET","CANCELLATION",original.lines.map(line=>({accountId:line.accountId,debit:line.credit,credit:line.debit,partyType:line.partyType??undefined,partyId:line.partyId??undefined,...line.foreignPricing?{foreignPricing:line.foreignPricing as Prisma.InputJsonValue}:{}})),original.id);
    if(item.lines.supplierFee.length)await post("SUPPLIER_FEE","CANCELLATION_COST",item.lines.supplierFee);
    await post("REFUND","CUSTOMER_REFUND",item.lines.payout);
   }
   await this.audit.log({db:tx,id,userId:user.id,action:"CANCEL_AND_REFUND_FOREIGN_TRANSPORT",entity:"TransportInvoice",entityId:invoiceId,after:{version:3,cancellationId:id,requestHash,cancelledAt:date.toISOString()}});
   await tx.transportBooking.updateMany({where:{invoiceId},data:{status:"CANCELLED"}});
   const record=await tx.transportCancellationRecord.findUniqueOrThrow({where:{id},include:{lines:{include:{journals:true}}}});
   await readForeignTransportRefund(tx,{...invoice,bookings:invoice.bookings.map(row=>({...row,status:"CANCELLED"}))},record);return transportInvoiceDetails(tx as PrismaService,user,invoiceId);
  },{maxWait:10000,timeout:60000});
 }
}
