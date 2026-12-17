import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {PrismaClient,Prisma} from "@prisma/client";
import {postTransportInvoice,transportInvoiceDetails} from "./transport-invoices";
import {ForeignTransportRefunds} from "./foreign-transport-refunds";
import {SupplierForeignSettlements} from "../finance/supplier-foreign-settlements";
import {ForeignSettlements} from "../finance/foreign-settlements";
import {AccountingService} from "../finance/accounting.service";
import {SequenceService} from "../common/sequence.service";
import {AuditService} from "../common/audit.service";
import {PdfController} from "../documents/documents.controller";
import {DocumentPdfService} from "../documents/document-pdf.service";
import {FinanceController} from "../finance/finance.controller";
import {ReportsService} from "../reports/reports.service";
import type {AuthUser} from "../auth/auth.types";
test("PG17 quoted transport full refund preserves actual payout, original nominal credits and immutable reviewed evidence",{skip:!process.env.ZAT_SYNTHETIC_DATABASE_URL},async()=>{
 const url=new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);assert.equal(url.hostname,"127.0.0.1");assert.match(url.pathname,/^\/zat_synthetic_[a-z0-9_]+$/);const db=new PrismaClient({datasourceUrl:url.toString()});
 try{
 for(const [code,type] of [["1100","ASSET"],["1200","ASSET"],["1300","ASSET"],["2100","LIABILITY"],["4400","REVENUE"],["5100","EXPENSE"],["4997","REVENUE"],["5997","EXPENSE"]] as const)await db.chartOfAccount.upsert({where:{code},update:{},create:{code,type,name:"Synthetic refund ledger"}});
 const tag=randomUUID(),branch=await db.branch.create({data:{code:tag,name:"Synthetic quoted refund branch"}}),staff=await db.user.create({data:{username:tag,email:tag+"@example.invalid",fullName:"Synthetic refund staff",passwordHash:"invalid"}}),customer=await db.customer.create({data:{customerNumber:tag,fullName:"Synthetic refund customer",branchId:branch.id}}),supplier=await db.supplier.create({data:{name:"Synthetic refund supplier"}});
 const actor={id:staff.id,isSuperAdmin:true,defaultBranchId:branch.id} as AuthUser,seq=new SequenceService(db as never),audit=new AuditService(db as never),accounting=new AccountingService(db as never,seq,audit),settlements=new ForeignSettlements(db as never,seq,audit,accounting),refunds=new ForeignTransportRefunds(db as never,accounting,audit),reports=new ReportsService(db as never,accounting);
 const gain=await db.chartOfAccount.findUniqueOrThrow({where:{code:"4997"}}),loss=await db.chartOfAccount.findUniqueOrThrow({where:{code:"5997"}});
 const create=async()=>{
  const invoice=await postTransportInvoice(db as never,seq,accounting,audit,actor,{date:"2001-01-01",trips:[{customerId:customer.id,supplierId:supplier.id,pickup:"Synthetic airport",dropoff:"Synthetic hotel",tripDate:"2001-02-01",tripTime:"10:00",paxCount:1,cost:"750.00",sellingPrice:"12500.00",foreignPricing:{buying:{currency:"SAR",amount:"10",roe:"75"},selling:{currency:"USD",amount:"100",roe:"125"}}}]},randomUUID());
  const candidates=await settlements.candidates({customerId:customer.id,branchId:branch.id,currency:"USD"},actor);
  const selected=candidates.rows.filter(row=>row.invoiceKey===`transportBookingId:${invoice.bookings[0].id}`);assert.equal(selected.length,1);
  await settlements.post(actor,{date:"2001-01-02",customerId:customer.id,branchId:branch.id,currency:"USD",roe:"150",method:"BANK",fxAccountId:gain.id,reviewed:true,lines:selected.map(row=>({lineId:row.lineId,reviewToken:row.reviewToken}))},randomUUID());return invoice;
 };
 const finance=new FinanceController(db as never,seq,audit,accounting),cashBefore=await finance.cashFlow({from:"2001-01-03",to:"2001-01-03"});
 const invoice=await create(),preview=await refunds.preview(actor,invoice.id);assert.equal(preview.rows.length,1);
 const body={date:"2001-01-03",reason:"Synthetic agreed quoted cancellation",method:"BANK",reviewed:true,supplierCreditReviewed:true,lines:preview.rows.map(row=>({bookingId:row.bookingId,reviewToken:row.reviewToken,customerFeeNative:"10.00",supplierFeeNative:"2.00",refundROE:"150",differenceAccountId:loss.id}))},key=randomUUID();
 const saved=await Promise.all(Array.from({length:4},()=>refunds.post(actor,invoice.id,body,key)));assert.ok(saved.every(row=>row.cancellation?.settlement));
 const cashAfter=await finance.cashFlow({from:"2001-01-03",to:"2001-01-03"});assert.equal(new Prisma.Decimal(cashAfter.outflows).minus(cashBefore.outflows).toFixed(2),"13500.00");
 const line=saved[0].cancellation!.settlement!.lines[0];assert.equal(line.originalPaid,"15000.00");assert.equal(line.refundAmount,"13500.00");assert.equal(line.foreign?.nativeRefund,"90.00");assert.equal(line.foreign?.customerFeeNative,"10.00");assert.equal((await refunds.recover(actor,invoice.id,key)).id,invoice.id);
 const stored=await db.transportCancellationRecord.findUniqueOrThrow({where:{invoiceId:invoice.id},include:{lines:{include:{journals:true}}}});assert.equal(stored.lines.length,1);assert.equal(stored.lines[0].refundAmount.toFixed(2),"11250.00");assert.equal(stored.lines[0].journals.length,4);
 const window={from:"2001-01-01",to:"2001-01-03"};assert.equal((await reports.run("foreign-customer-ledger",{...window,currency:"USD",partyId:customer.id})).rows.at(-1)?.balance,"0.00");assert.equal((await reports.run("foreign-supplier-ledger",{...window,currency:"SAR",partyId:supplier.id})).rows.at(-1)?.balance,"-2.00");
 const journals=await db.journalEntry.findMany({where:{module:"transport",sourceId:invoice.bookings[0].id},include:{lines:true}});for(const journal of journals)assert.equal(journal.lines.reduce((sum,row)=>sum.plus(row.debit).minus(row.credit),new Prisma.Decimal(0)).toFixed(2),"0.00");
 await assert.rejects(refunds.post(actor,invoice.id,{...body,reason:"Changed"},key),{status:409});await assert.rejects(refunds.post(actor,invoice.id,body,randomUUID()),{status:409});
 await assert.rejects(db.transportCancellationLine.update({where:{id:stored.lines[0].id},data:{foreignPricing:Prisma.DbNull}}));await assert.rejects(db.transportCancellationRecord.update({where:{id:stored.id},data:{reason:"Tampered"}}));await assert.rejects(db.transportCancellationJournalLink.delete({where:{id:stored.lines[0].journals[0].id}}));
 assert.equal((await transportInvoiceDetails(db as never,actor,invoice.id)).cancellation?.settlement?.lines[0].refundAmount,"13500.00");
 for(const mode of ["INCLUDED","EXCLUDED"] as const){
  const output:string[]=[],doc={fontSize:()=>doc,text:(value:string)=>{output.push(value);return doc;}};const pdf=new DocumentPdfService(db as never),renderer={parseMode:pdf.parseMode.bind(pdf),customerLines:pdf.customerLines.bind(pdf),writeKV:(_doc:unknown,rows:[string,string][])=>output.push(...rows.flat()),pipeA4:(_res:unknown,_name:string,_mode:string,draw:(doc:unknown)=>void)=>draw(doc)};
  await new PdfController(db as never,renderer as never).transportInvoice(invoice.id,mode,{} as never,{user:actor} as never);
  for(const shown of ["USD 90.00","USD 10.00","13500.00"])assert.equal(output.includes(shown),mode==="INCLUDED");
  for(const secret of ["SAR 2.00","750.00","2250.00","11250.00"])assert.ok(output.every(value=>!value.includes(secret)));
 }
 const refundJournal=stored.lines[0].journals.find(row=>row.role==="REFUND")!;
 await assert.rejects(db.journalEntry.update({where:{id:refundJournal.journalId},data:{status:"DRAFT"}}));
 const represented=await db.payment.create({data:{paymentNo:randomUUID(),amount:"13500.00",date:new Date("2001-01-03T00:00:00.000Z"),method:"BANK",journalId:refundJournal.journalId}});
 assert.equal((await finance.cashFlow({from:"2001-01-03",to:"2001-01-03"})).outflows,cashAfter.outflows);await db.payment.delete({where:{id:represented.id}});
 await accounting.postRefund({userId:actor.id,amount:"1.00",module:"service",sourceId:"synthetic-credit-"+tag,customerId:customer.id,branchId:branch.id,date:new Date("2001-01-03T00:00:00.000Z")});
 assert.equal((await finance.cashFlow({from:"2001-01-03",to:"2001-01-03"})).outflows,cashAfter.outflows);

 const refundLeg=await db.journalLine.findFirstOrThrow({where:{journalId:refundJournal.journalId}});await assert.rejects(db.journalLine.update({where:{id:refundLeg.id},data:{debit:"1"}}));
 await assert.rejects(db.journalLine.create({data:{journalId:refundJournal.journalId,accountId:refundLeg.accountId,debit:"1",credit:"0"}}));
 const rls=await db.$queryRaw<{count:bigint}[]>`SELECT count(*) FROM pg_class WHERE relname IN ('TransportCancellationRecord','TransportCancellationLine','TransportCancellationJournalLink') AND relrowsecurity`;assert.equal(Number(rls[0].count),3);
 const next=await create(),nextPreview=await refunds.preview(actor,next.id),nextBody={...body,lines:nextPreview.rows.map(row=>({...body.lines[0],bookingId:row.bookingId,reviewToken:row.reviewToken}))};
 await assert.rejects(refunds.post(actor,next.id,{...nextBody,lines:nextBody.lines.map(row=>({...row,reviewToken:"a".repeat(64)}))},randomUUID()),{status:409});
 await assert.rejects(refunds.post(actor,next.id,{...nextBody,date:"2001-01-01"},randomUUID()),{status:400});
 await assert.rejects(refunds.post(actor,next.id,{...nextBody,lines:nextBody.lines.map(row=>({...row,customerFeeNative:"100.01"}))},randomUUID()),{status:400});
 const oldFlag=process.env.BUSINESS_WRITES_DISABLED;try{process.env.BUSINESS_WRITES_DISABLED="true";await assert.rejects(refunds.post(actor,next.id,nextBody,randomUUID()),{status:503});}finally{if(oldFlag===undefined)delete process.env.BUSINESS_WRITES_DISABLED;else process.env.BUSINESS_WRITES_DISABLED=oldFlag;}
 const misclassified={accountByCode:async(code:string,tx?:Parameters<AccountingService["accountByCode"]>[1])=>{const row=await accounting.accountByCode(code,tx);return code==="1200"?{...row,type:"EXPENSE"}:row;},postJournal:accounting.postJournal.bind(accounting)};
 await assert.rejects(new ForeignTransportRefunds(db as never,misclassified as never,audit).post(actor,next.id,nextBody,randomUUID()),{status:400});
 const count=await db.transportCancellationRecord.count(),journalCount=await db.journalEntry.count(),broken={log:async()=>{throw new Error("Synthetic refund audit failure");}};
 await assert.rejects(new ForeignTransportRefunds(db as never,accounting,broken as never).post(actor,next.id,nextBody,randomUUID()));assert.equal(await db.transportCancellationRecord.count(),count);assert.equal(await db.journalEntry.count(),journalCount);assert.notEqual((await db.transportBooking.findUniqueOrThrow({where:{id:next.bookings[0].id}})).status,"CANCELLED");
 await assert.rejects(refunds.post({...actor,isSuperAdmin:false},next.id,nextBody,randomUUID()),{status:403});
 // Supplier payment followed by a reviewed transport refund leaves a recoverable native supplier credit.
 const paidSupplier=await db.supplier.create({data:{name:"Synthetic paid transport supplier"}});
 const paidInvoice=await postTransportInvoice(db as never,seq,accounting,audit,actor,{date:"2001-01-01",trips:[{customerId:customer.id,supplierId:paidSupplier.id,pickup:"Synthetic paid airport",dropoff:"Synthetic paid hotel",tripDate:"2001-02-01",tripTime:"10:00",paxCount:1,cost:"750.00",sellingPrice:"12500.00",foreignPricing:{buying:{currency:"SAR",amount:"10",roe:"75"},selling:{currency:"USD",amount:"100",roe:"125"}}}]},randomUUID());
 const customerOpen=(await settlements.candidates({customerId:customer.id,branchId:branch.id,currency:"USD"},actor)).rows.filter(r=>r.invoiceKey==="transportBookingId:"+paidInvoice.bookings[0].id);
 await settlements.post(actor,{date:"2001-01-02",customerId:customer.id,branchId:branch.id,currency:"USD",roe:"150",method:"BANK",fxAccountId:gain.id,reviewed:true,lines:customerOpen.map(r=>({lineId:r.lineId,reviewToken:r.reviewToken}))},randomUUID());
 const supplierPayments=new SupplierForeignSettlements(db as never,seq,audit,accounting),supplierQuery={supplierId:paidSupplier.id,branchId:branch.id,currency:"SAR"},supplierOpen=(await supplierPayments.candidates(supplierQuery,actor)).rows;
 await supplierPayments.post(actor,{...supplierQuery,date:"2001-01-02",roe:"75",method:"BANK",reviewed:true,lines:supplierOpen.map(r=>({lineId:r.lineId,reviewToken:r.reviewToken}))},randomUUID());
 const paidPreview=await refunds.preview(actor,paidInvoice.id),paidBody={...body,lines:paidPreview.rows.map(r=>({...body.lines[0],bookingId:r.bookingId,reviewToken:r.reviewToken}))};
 assert.equal((await refunds.post(actor,paidInvoice.id,paidBody,randomUUID())).cancellation?.settlement?.lines[0].refundAmount,"13500.00");
 const paidLedger=await reports.run("foreign-supplier-ledger",{...window,currency:"SAR",partyId:paidSupplier.id});assert.equal(new Prisma.Decimal(String(paidLedger.rows.at(-1)?.balance)).abs().toFixed(2),"8.00");
 }finally{await db.$disconnect();}
});
