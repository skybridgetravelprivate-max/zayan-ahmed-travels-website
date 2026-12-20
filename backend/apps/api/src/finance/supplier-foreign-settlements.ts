import {BadRequestException,ConflictException,NotFoundException,ServiceUnavailableException} from "@nestjs/common";
import {createHash} from "node:crypto";
import {Prisma} from "@prisma/client";
import type {PrismaService} from "../common/prisma.service";
import type {SequenceService} from "../common/sequence.service";
import type {AuditService} from "../common/audit.service";
import type {AuthUser} from "../auth/auth.types";
import {type AccountingService,GL,type JournalLineInput} from "./accounting.service";
import {assertBaseCurrency} from "./base-currency";
import {foreignSettlementAuthority,foreignSettlementInput,foreignSettlementReference} from "./foreign-settlement-input";
import {submissionId} from "../common/submission-id";
import {foreignSettlementPricing} from "../../../../packages/config/foreign-settlement-pricing.cjs";
import {readForeignLinePricing,quotationCurrencies} from "../../../../packages/config/foreign-pricing.cjs";
import {foreignSourceIdentity,lockForeignSettlementSources,type ForeignOriginalLine} from "./foreign-settlement-sources";
import {foreignOriginalInclude,supplierForeignSource,supplierReviewToken,canonical,journalShape} from "./supplier-foreign-source";

export function supplierSettlementInput(raw:unknown){
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new BadRequestException("Review supplier settlement");
 const r=raw as Record<string,unknown>;
 if(Object.keys(r).some(k=>!["date","supplierId","branchId","currency","roe","method","fxAccountId","lines","reviewed"].includes(k)))throw new BadRequestException("Unsupported supplier settlement field");
 const {supplierId,...rest}=r,p=foreignSettlementInput({...rest,customerId:supplierId});
 const {customerId,...parsed}=p;return {...parsed,supplierId:customerId};
}
const identity=(u:AuthUser,key:unknown)=>"sfs_"+submissionId("supplier-foreign-settlement",[u.id],key).split(":")[1];
const sha=(v:string)=>createHash("sha256").update(v).digest("hex");
const conflict=()=>new ConflictException("Refresh original supplier balances and review any unallocated payments or credits");
const calculation=(currency:string,roe:string,lines:{id:string;foreignPricing:unknown}[])=>{
 const p=foreignSettlementPricing({currency,roe,lines:lines.map(l=>({lineId:l.id,quotation:readForeignLinePricing(l.foreignPricing)}))});
 return {...p,paidPKR:p.receivedPKR,gainPKR:p.lossPKR,lossPKR:p.gainPKR};
};
const paymentLines=(p:ReturnType<typeof calculation>,originals:{id:string;accountId:string;foreignPricing:unknown}[],supplierId:string,cashId:string,differenceId:string|null):JournalLineInput[]=>{
 const lines:JournalLineInput[]=p.allocations.map(a=>({accountId:originals.find(l=>l.id===a.lineId)!.accountId,debit:a.bookedPKR,credit:0,partyType:"supplier",partyId:supplierId,foreignPricing:a.quotation}));
 lines.push({accountId:cashId,debit:0,credit:p.paidPKR});
 if(p.lossPKR!=="0.00")lines.push({accountId:differenceId!,debit:p.lossPKR,credit:0});
 if(p.gainPKR!=="0.00")lines.push({accountId:differenceId!,debit:0,credit:p.gainPKR});return lines;
};
export class SupplierForeignSettlements{
 constructor(private db:PrismaService,private seq:SequenceService,private audit:AuditService,private accounting:AccountingService){}
 private authority(user:AuthUser,write=false){foreignSettlementAuthority(user);if(write&&process.env.BUSINESS_WRITES_DISABLED&&process.env.BUSINESS_WRITES_DISABLED!=="false")throw new ServiceUnavailableException("Business writes are temporarily disabled");}
 private async party(tx:Prisma.TransactionClient,supplierId:string,branchId:string){
  await tx.$queryRaw`SELECT id FROM "Branch" WHERE id=${branchId} FOR SHARE`;await tx.$queryRaw`SELECT id FROM "Supplier" WHERE id=${supplierId} FOR SHARE`;
  const [supplier,branch]=await Promise.all([tx.supplier.findUnique({where:{id:supplierId}}),tx.branch.findUnique({where:{id:branchId}})]);
  if(!supplier||supplier.deletedAt||supplier.status!=="ACTIVE"||!branch||branch.status!=="ACTIVE")throw new NotFoundException("Supplier or branch unavailable");
  // Unassigned legacy AP debits cannot be inferred to settle a particular original quotation.
  const ambiguous=await tx.journalLine.findFirst({where:{partyType:"supplier",partyId:supplierId,account:{code:GL.AP},debit:{gt:0},journal:{branchId,status:{in:["POSTED","REVERSED"]},NOT:{module:{in:["supplier-foreign-settlement","supplier-foreign-partial"]}}}},select:{id:true}});
  if(ambiguous)throw conflict();return {supplier:supplier.name,branch:branch.name};
 }
 private eligible(l:ForeignOriginalLine,supplierId:string,branchId:string,currency:string){const q=readForeignLinePricing(l.foreignPricing);if(!q||q.currency!==currency||q.amount==="0.00"||q.baseAmount==="0.00"||l.account.code!==GL.AP||l.account.type!=="LIABILITY"||l.partyType!=="supplier"||l.partyId!==supplierId||!l.debit.isZero()||l.credit.toFixed(2)!==q.baseAmount||l.journal.kind!=="COST"||l.journal.status!=="POSTED"||l.journal.branchId!==branchId)throw conflict();return q;}
 async candidates(query:{supplierId?:string;branchId?:string;currency?:string},user:AuthUser){this.authority(user);const supplierId=foreignSettlementReference(query.supplierId),branchId=foreignSettlementReference(query.branchId),currency=query.currency;if(!currency||currency==="PKR"||!quotationCurrencies.includes(currency))throw new BadRequestException("Select original foreign currency");
  return this.db.$transaction(async tx=>{const party=await this.party(tx,supplierId,branchId);const lines=await tx.journalLine.findMany({where:{partyType:"supplier",partyId:supplierId,credit:{gt:0},debit:0,account:{code:GL.AP},supplierForeignAllocation:{is:null},supplierForeignPartialPayments:{none:{}},foreignPricing:{path:["currency"],equals:currency},journal:{branchId,kind:"COST",status:"POSTED"}},include:foreignOriginalInclude,orderBy:[{journal:{date:"asc"}},{id:"asc"}],take:100});await lockForeignSettlementSources(tx,lines);const rows=[];let excluded=0;
   for(const l of lines)try{const quotation=this.eligible(l,supplierId,branchId,currency),s=await supplierForeignSource(tx,l);rows.push({lineId:l.id,invoiceKey:s.key,reference:s.reference,source:s.field,date:s.date,quotation,reviewToken:supplierReviewToken(l,s)});}catch(e){if(e instanceof ConflictException||e instanceof BadRequestException||e instanceof NotFoundException)excluded++;else throw e;}
   return {...party,currency,paidCurrency:"PKR",rows,excluded};},{maxWait:10000,timeout:60000});
 }
 async details(user:AuthUser,id:string){this.authority(user);return this.db.$transaction(tx=>this.read(tx,foreignSettlementReference(id)),{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});}
 async submission(user:AuthUser,key:unknown){return this.details(user,identity(user,key));}
 async history(user:AuthUser,query:{page?:string}){this.authority(user);const page=Number(query.page||1);if(!Number.isSafeInteger(page)||page<1||page>100000)throw new BadRequestException("Invalid page");const [total,rows]=await this.db.$transaction([this.db.supplierForeignSettlement.count(),this.db.supplierForeignSettlement.findMany({skip:(page-1)*50,take:50,orderBy:[{date:"desc"},{id:"desc"}],select:{id:true,settlementNumber:true,date:true,currency:true,nativeAmount:true,paidPKR:true,supplier:{select:{name:true}}}})]);return {total,rows,page,pageSize:50};}
 private async read(tx:Prisma.TransactionClient,id:string){
  const r=await tx.supplierForeignSettlement.findUnique({where:{id},include:{supplier:{select:{name:true}},payment:true,allocations:{include:{originalJournalLine:{include:foreignOriginalInclude}}}}});if(!r)throw new NotFoundException("Supplier settlement not confirmed");
  const fail=():never=>{throw new ConflictException("Saved supplier settlement evidence requires review; do not post again");};
  const p=calculation(r.currency,r.roe,r.allocations.map(a=>({id:a.originalJournalLineId,foreignPricing:a.originalQuotation}))),snapshot=r.pricing as {calculation?:unknown;sources?:{lineId:string;reference:string;source:string;sourceId:string}[]};
  if(canonical(p)!==canonical(snapshot.calculation)||!snapshot.sources||snapshot.sources.length!==r.allocations.length||new Set(snapshot.sources.map(s=>s.lineId)).size!==r.allocations.length||["nativeAmount","bookedPKR","paidPKR","gainPKR","lossPKR"].some(k=>r[k as "nativeAmount"].toFixed(2)!==p[k as "nativeAmount"]))return fail();
  const payment=r.payment,j=payment.journalId?await tx.journalEntry.findUnique({where:{id:payment.journalId},include:{lines:true}}):null;
  if(!j||j.module!=="supplier-foreign-settlement"||j.sourceId!==r.id||j.kind!=="PAYMENT"||j.status!=="POSTED"||j.branchId!==r.branchId||j.date.getTime()!==r.date.getTime()||payment.supplierId!==r.supplierId||payment.branchId!==r.branchId||payment.date.getTime()!==r.date.getTime()||!payment.amount.eq(r.paidPKR)||!["CASH","BANK"].includes(payment.method))return fail();
  for(const a of r.allocations){const l=a.originalJournalLine,s=foreignSourceIdentity(l),q=this.eligible(l,r.supplierId,r.branchId,r.currency),v=p.allocations.find(x=>x.lineId===l.id),ref=snapshot.sources.find(x=>x.lineId===l.id);if(!v||!ref||ref.source!==s.field||ref.sourceId!==s.id||!ref.reference||ref.reference.length>200||l.journal.date>r.date||canonical(q)!==canonical(a.originalQuotation)||a.nativeAmount.toFixed(2)!==v.nativeAmount||a.bookedPKR.toFixed(2)!==v.bookedPKR||a.paidPKR.toFixed(2)!==v.receivedPKR)return fail();}
  const expected=paymentLines(p,r.allocations.map(a=>a.originalJournalLine),r.supplierId,r.cashAccountId,r.differenceAccountId).map(l=>({...l,debit:new Prisma.Decimal(l.debit),credit:new Prisma.Decimal(l.credit)}));if(canonical(journalShape(j.lines))!==canonical(journalShape(expected)))return fail();
  if(!await tx.auditLog.findFirst({where:{entity:"SupplierForeignSettlement",entityId:r.id,action:"POST_SUPPLIER_FOREIGN_SETTLEMENT",userId:r.createdById,after:{path:["fingerprint"],equals:r.fingerprint}}}))return fail();
  return {id:r.id,settlementNumber:r.settlementNumber,date:r.date.toISOString(),supplier:r.supplier.name,currency:r.currency,roe:r.roe,nativeAmount:p.nativeAmount,bookedPKR:p.bookedPKR,paidPKR:p.paidPKR,gainPKR:p.gainPKR,lossPKR:p.lossPKR,paidCurrency:"PKR",method:payment.method,paymentId:payment.id,paymentNo:payment.paymentNo,allocations:r.allocations.map(a=>({lineId:a.originalJournalLineId,reference:snapshot.sources!.find(s=>s.lineId===a.originalJournalLineId)!.reference,nativeAmount:a.nativeAmount.toFixed(2),bookedPKR:a.bookedPKR.toFixed(2),paidPKR:a.paidPKR.toFixed(2)}))};
 }
 async post(user:AuthUser,raw:unknown,key:unknown){this.authority(user,true);const input=supplierSettlementInput(raw),id=identity(user,key),fingerprint=sha(canonical(input));let replay=false;try{return await this.db.$transaction(async tx=>{
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id},31))::text`;
  const prior=await tx.supplierForeignSettlement.findUnique({where:{id}});if(prior){replay=true;if(prior.fingerprint!==fingerprint||prior.createdById!==user.id)throw conflict();return this.read(tx,id);}
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`supplier-payment:${input.supplierId}:${input.branchId}`},2))::text`;
  await assertBaseCurrency(tx,{currency:"PKR"});await this.party(tx,input.supplierId,input.branchId);
  const ids=input.lines.map(l=>l.lineId);let originals=await tx.journalLine.findMany({where:{id:{in:ids},supplierForeignAllocation:{is:null},supplierForeignPartialPayments:{none:{}}},include:foreignOriginalInclude});if(originals.length!==ids.length||new Set(originals.map(l=>foreignSourceIdentity(l).key)).size>25)throw conflict();
  await lockForeignSettlementSources(tx,originals);await tx.$queryRaw(Prisma.sql`SELECT id FROM "JournalLine" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`);
  originals=await tx.journalLine.findMany({where:{id:{in:ids},supplierForeignAllocation:{is:null},supplierForeignPartialPayments:{none:{}}},include:foreignOriginalInclude});if(originals.length!==ids.length)throw conflict();
  const sources=[];for(const l of originals){this.eligible(l,input.supplierId,input.branchId,input.currency);const s=await supplierForeignSource(tx,l);if(supplierReviewToken(l,s)!==input.lines.find(x=>x.lineId===l.id)!.reviewToken||new Date(input.date)<new Date(s.date))throw conflict();sources.push({lineId:l.id,reference:s.reference,source:s.field,sourceId:s.id});}
  const p=calculation(input.currency,input.roe,originals),hasDifference=p.gainPKR!=="0.00"||p.lossPKR!=="0.00";if(hasDifference!==!!input.fxAccountId)throw new BadRequestException("Select a difference account exactly when a difference exists");
  let cash=await this.accounting.accountByCode(input.method==="CASH"?GL.CASH:GL.BANK,tx);let fx=input.fxAccountId?await tx.chartOfAccount.findUnique({where:{id:input.fxAccountId}}):null;const accountIds=[...new Set([cash.id,...originals.map(l=>l.accountId),...(input.fxAccountId?[input.fxAccountId]:[])])].sort();
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "ChartOfAccount" WHERE id IN (${Prisma.join(accountIds)}) ORDER BY id FOR SHARE`);
  cash=await tx.chartOfAccount.findUniqueOrThrow({where:{id:cash.id}});fx=input.fxAccountId?await tx.chartOfAccount.findUnique({where:{id:input.fxAccountId}}):null;
  if(cash.type!=="ASSET"||hasDifference&&(!fx||fx.type!==(p.gainPKR!=="0.00"?"REVENUE":"EXPENSE")))throw new BadRequestException("Invalid cash or difference ledger type");
  const date=new Date(input.date+"T00:00:00.000Z"),settlementNumber=await this.seq.next("supplier-foreign-settlement","FXPAY",tx);
  const j=await this.accounting.postJournal({db:tx,id:"j_"+id,userId:user.id,branchId:input.branchId,date,kind:"PAYMENT",module:"supplier-foreign-settlement",sourceId:id,memo:`Supplier settlement ${settlementNumber}`,lines:paymentLines(p,originals,input.supplierId,cash.id,input.fxAccountId)});
  const payment=await tx.payment.create({data:{id:"pay_"+id,paymentNo:await this.seq.next("pay","ZAT-PAY",tx),supplierId:input.supplierId,branchId:input.branchId,amount:p.paidPKR,date,method:input.method,journalId:j.id,notes:`Recorded supplier settlement ${settlementNumber}`}});
  await tx.supplierForeignSettlement.create({data:{id,settlementNumber,fingerprint,createdById:user.id,supplierId:input.supplierId,branchId:input.branchId,paymentId:payment.id,cashAccountId:cash.id,differenceAccountId:input.fxAccountId,date,currency:p.currency,roe:p.roe,nativeAmount:p.nativeAmount,bookedPKR:p.bookedPKR,paidPKR:p.paidPKR,gainPKR:p.gainPKR,lossPKR:p.lossPKR,pricing:{calculation:p,sources},allocations:{create:p.allocations.map(a=>({id:"sfsa_"+sha(id+":"+a.lineId),originalJournalLineId:a.lineId,originalQuotation:a.quotation,nativeAmount:a.nativeAmount,bookedPKR:a.bookedPKR,paidPKR:a.receivedPKR}))}}});
  await this.audit.log({db:tx,userId:user.id,entity:"SupplierForeignSettlement",entityId:id,action:"POST_SUPPLIER_FOREIGN_SETTLEMENT",after:{fingerprint,allocationCount:ids.length}});return this.read(tx,id);
 },{maxWait:10000,timeout:60000});}catch(e){if(!replay&&e instanceof ConflictException)throw new ConflictException({code:"SUPPLIER_SETTLEMENT_NOT_POSTED",message:e.message});throw e;}}
}
