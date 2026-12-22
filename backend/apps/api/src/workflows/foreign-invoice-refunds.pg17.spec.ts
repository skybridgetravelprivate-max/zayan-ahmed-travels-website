import "reflect-metadata";
import test from "node:test";import assert from "node:assert/strict";import {randomUUID} from "node:crypto";
import {PrismaClient,Prisma} from "@prisma/client";
import {ForeignInvoiceRefunds} from "./foreign-invoice-refunds";import type {RefundSource} from "./foreign-invoice-refund-source";
import {ForeignSettlements} from "../finance/foreign-settlements";import {SupplierForeignSettlements} from "../finance/supplier-foreign-settlements";
import {AccountingService} from "../finance/accounting.service";import {SequenceService} from "../common/sequence.service";import {AuditService} from "../common/audit.service";
import {postServiceVoucher} from "../finance/service-vouchers";import {postPackageVoucher} from "../umrah/package-vouchers";import {postTicketVoucher} from "./ticket-vouchers";import {ReservationService} from "../reservation/reservation.service";
import {FinanceController} from "../finance/finance.controller";import {ReportsService} from "../reports/reports.service";import {PdfController} from "../documents/documents.controller";import type {AuthUser} from "../auth/auth.types";
import {holdTicketSeats,changeTicketSeatBooking} from "./ticket-seat-bookings";
import {returnRefundedTicketSeats,refundedSeatReturnInput} from "./refunded-ticket-seat-return";
import {PartialInvoiceCancellations} from "./partial-invoice-cancellations";
import {ReceiptOperations} from "../finance/receipt-operations";
import {ForeignPartialReceipts} from "../finance/foreign-partial-receipts";
import {SupplierForeignPartials} from "../finance/supplier-foreign-partials";
test("PG17 quoted refunds cover ticket hotel package general and visa with allocated receipts and supplier credit",{skip:!process.env.ZAT_SYNTHETIC_DATABASE_URL},async()=>{
 const url=new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);assert.equal(url.hostname,"127.0.0.1");assert.match(url.pathname,/^\/zat_synthetic_[a-z0-9_]+$/);const db=new PrismaClient({datasourceUrl:url.toString()});
 try{
  for(const [code,type] of [["1100","ASSET"],["1200","ASSET"],["1300","ASSET"],["2100","LIABILITY"],["4100","REVENUE"],["4200","REVENUE"],["4300","REVENUE"],["4400","REVENUE"],["4500","REVENUE"],["4600","REVENUE"],["5100","EXPENSE"],["4996","REVENUE"],["5996","EXPENSE"]]as const)await db.chartOfAccount.upsert({where:{code},update:{},create:{code,type,name:"Synthetic invoice refund account"}});
  const tag=randomUUID(),branch=await db.branch.create({data:{code:tag,name:"Synthetic invoice refund branch"}}),staff=await db.user.create({data:{username:tag,email:tag+"@example.invalid",fullName:"Synthetic refund staff",passwordHash:"invalid"}}),customer=await db.customer.create({data:{customerNumber:tag,fullName:"Synthetic refund customer",branchId:branch.id}}),supplier=await db.supplier.create({data:{name:"Synthetic refund supplier"}}),hotel=await db.hotel.create({data:{hotelNumber:tag,name:"Synthetic refund hotel",city:"Makkah",country:"Saudi Arabia"}});
  const actor={id:staff.id,isSuperAdmin:true,defaultBranchId:branch.id}as AuthUser,seq=new SequenceService(db as never),audit=new AuditService(db as never),acc=new AccountingService(db as never,seq,audit),refunds=new ForeignInvoiceRefunds(db as never,seq,audit,acc),settlements=new ForeignSettlements(db as never,seq,audit,acc),supplierPayments=new SupplierForeignSettlements(db as never,seq,audit,acc),hotels=new ReservationService(db as never,seq,audit,acc),reports=new ReportsService(db as never,acc),finance=new FinanceController(db as never,seq,audit,acc);
  const gain=await db.chartOfAccount.findUniqueOrThrow({where:{code:"4996"}}),loss=await db.chartOfAccount.findUniqueOrThrow({where:{code:"5996"}}),q={buying:{currency:"SAR",amount:"10",roe:"75"},selling:{currency:"USD",amount:"100",roe:"125"}},common={date:"2003-01-01",customerId:customer.id,supplierId:supplier.id};
  const general=await postServiceVoucher(db as never,seq,acc,audit,actor,{...common,foreignPricing:q,lines:[{description:"Synthetic general",qty:1,cost:"750",unitPrice:"12500"}]},randomUUID(),"GENERAL");
  const visa=await postServiceVoucher(db as never,seq,acc,audit,actor,{...common,lines:[{description:"Synthetic visa",qty:1,cost:"750",unitPrice:"12500",foreignPricing:q,visaDetails:{fullName:"Synthetic customer",passportNo:"SYNREF",country:"Synthetic"}}]},randomUUID(),"VISA");
  const hotelInvoice=await hotels.createInvoice(actor,{date:common.date,customerId:customer.id,stays:[{hotelId:hotel.id,supplierId:supplier.id,checkIn:"2003-02-01",nights:1,rooms:1,occupancy:2,foreignNightlyPricing:q}]},randomUUID());
  const ticket=await postTicketVoucher(db as never,seq,acc,audit,actor,{date:common.date,branchId:branch.id,tickets:[{ticketNumber:randomUUID(),customerId:customer.id,supplierId:supplier.id,cost:"750",net:"12500",foreignPricing:q}]},randomUUID());
  const pack=await postPackageVoucher(db as never,seq,audit,acc,actor,{date:common.date,customerId:customer.id,components:[{kind:"HOTEL",description:"Synthetic package",qty:1,buying:"750",selling:"12500",supplierId:supplier.id,foreignPricing:q}]},randomUUID());
  const cquery={customerId:customer.id,branchId:branch.id,currency:"USD"},candidates=await settlements.candidates(cquery,actor);assert.equal(candidates.rows.length,5);await settlements.post(actor,{...cquery,date:"2003-01-02",roe:"150",method:"BANK",fxAccountId:gain.id,reviewed:true,lines:candidates.rows.map(r=>({lineId:r.lineId,reviewToken:r.reviewToken}))},randomUUID());
  const squery={supplierId:supplier.id,branchId:branch.id,currency:"SAR"},payables=await supplierPayments.candidates(squery,actor);assert.equal(payables.rows.length,5);await supplierPayments.post(actor,{...squery,date:"2003-01-02",roe:"80",method:"BANK",fxAccountId:loss.id,reviewed:true,lines:payables.rows.map(r=>({lineId:r.lineId,reviewToken:r.reviewToken}))},randomUUID());
  const before=await finance.cashFlow({from:"2003-01-03",to:"2003-01-03"});
  const sources:[RefundSource,string][]=[["invoice",general.id],["invoice",visa.id],["hotel",hotelInvoice.id],["ticket",ticket.tickets[0].id],["package",pack.id]];
  for(const [kind,id]of sources){const preview=await refunds.preview(actor,kind,id);assert.equal(preview.rows.length,1);const body={date:"2003-01-03",reason:"Synthetic fully reviewed cancellation",method:"BANK",reviewed:true,supplierCreditReviewed:true,lines:preview.rows.map(r=>({allocationId:r.allocationId,reviewToken:r.reviewToken,customerFeeNative:"10.00",supplierFeeNative:"2.00",refundROE:"160",differenceAccountId:loss.id}))};
   await assert.rejects(refunds.post({...actor,isSuperAdmin:false},kind,id,body,randomUUID()),{status:403});await assert.rejects(refunds.post(actor,kind,id,{...body,date:"2002-12-31"},randomUUID()),{status:400});
   const count=async()=>[await db.invoiceForeignRefund.count(),await db.invoiceForeignRefundLine.count(),await db.journalEntry.count()];const countBefore=await count();
   await assert.rejects(new ForeignInvoiceRefunds(db as never,seq,{log:async()=>{throw Error("Synthetic refund audit failure");}}as never,acc).post(actor,kind,id,body,randomUUID()));assert.deepEqual(await count(),countBefore);
   await assert.rejects(refunds.post(actor,kind,id,{...body,lines:[{...body.lines[0],reviewToken:"0".repeat(64)}]},randomUUID()),{status:409});
   await assert.rejects(refunds.post(actor,kind,id,{...body,lines:[{...body.lines[0],customerFeeNative:"100.01"}]},randomUUID()),{status:400});
   const key=randomUUID(),saved=await Promise.all(Array.from({length:4},()=>refunds.post(actor,kind,id,body,key)));assert.equal(new Set(saved.map(r=>r.id)).size,1);const result=saved[0];assert.equal(result.paidPKR,"14400.00");assert.equal(result.lines[0].nativeRefund,"90.00");assert.equal(result.lines[0].customerFeeNative,"10.00");assert.deepEqual(await refunds.recover(actor,kind,id,key),result);
   await assert.rejects(refunds.post(actor,kind,id,{...body,reason:"Changed"},key),{status:409});await assert.rejects(db.invoiceForeignRefund.delete({where:{id:result.id}}));
   const header=await db.invoiceForeignRefund.findUniqueOrThrow({where:{id:result.id},include:{journals:true}});await assert.rejects(db.journalEntry.update({where:{id:header.journals[0].journalId},data:{memo:"Synthetic forbidden mutation"}}));
   if(kind==="invoice"){await assert.rejects(db.serviceInvoice.update({where:{id},data:{paid:"1"}}));const child=await db.serviceInvoiceLine.findFirstOrThrow({where:{invoiceId:id}});await assert.rejects(db.serviceInvoiceLine.update({where:{id:child.id},data:{unitCost:"1"}}));}
   const output:string[]=[],doc={fontSize:()=>doc,text:(s:string)=>{output.push(s);return doc;}},pdf={parseMode:(s:string)=>s==="EXCLUDED"?"EXCLUDED":"INCLUDED",writeKV:(_d:unknown,pairs:[string,string][])=>{output.push(...pairs.flat());},pipeA4:(_r:unknown,_f:string,_m:string,draw:(d:unknown)=>void)=>draw(doc)};const controller=new PdfController(db as never,pdf as never);
   await controller.invoiceForeignRefund(result.id,"INCLUDED",{}as never,{user:actor}as never);assert.ok(output.includes("USD 90.00"));assert.ok(output.includes("14400.00"));assert.doesNotMatch(output.join(" "),/SAR|750\.00|3150\.00|supplier|gain|loss/i);output.length=0;await controller.invoiceForeignRefund(result.id,"EXCLUDED",{}as never,{user:actor}as never);assert.doesNotMatch(output.join(" "),/90\.00|14400\.00|10\.00|160/);
  }
  const flow=await finance.cashFlow({from:"2003-01-03",to:"2003-01-03"});assert.equal(new Prisma.Decimal(flow.outflows).minus(before.outflows).toFixed(2),"72000.00");
  const customerLedger=await reports.run("foreign-customer-ledger",{from:common.date,to:"2003-01-03",currency:"USD",partyId:customer.id});assert.equal(customerLedger.rows.at(-1)?.balance,"0.00");const supplierLedger=await reports.run("foreign-supplier-ledger",{from:common.date,to:"2003-01-03",currency:"SAR",partyId:supplier.id});assert.equal(new Prisma.Decimal(String(supplierLedger.rows.at(-1)?.balance)).abs().toFixed(2),"40.00");
  assert.equal((await db.ticketSale.findUniqueOrThrow({where:{id:ticket.tickets[0].id}})).status,"REFUNDED");assert.equal((await db.hotelBooking.findUniqueOrThrow({where:{id:hotelInvoice.id}})).status,"CANCELLED");assert.equal((await db.umrahBooking.findUniqueOrThrow({where:{id:pack.id}})).status,"CANCELLED");assert.equal((await db.serviceInvoice.findUniqueOrThrow({where:{id:visa.id}})).status,"CANCELLED");
  // Group financial refunds retain inventory until every ticket is proved refunded.
  const group=await db.ticketGroup.create({data:{groupNumber:randomUUID(),supplierId:supplier.id,totalSeats:5,status:"OPEN"}});
  const seat=await holdTicketSeats(db as never,seq,audit,actor,{groupId:group.id,customerId:customer.id,seats:2},randomUUID());
  await changeTicketSeatBooking(db as never,audit,actor,seat.id,"confirm",randomUUID());
  const passengers=await Promise.all([1,2].map(()=>db.passenger.create({data:{fullName:"Synthetic grouped refund passenger",customerId:customer.id}})));
  const grouped=await postTicketVoucher(db as never,seq,acc,audit,actor,{date:common.date,branchId:branch.id,seatBookingId:seat.id,tickets:passengers.map(p=>({ticketNumber:randomUUID(),passengerId:p.id,customerId:customer.id,supplierId:supplier.id,cost:"750",net:"12500",foreignPricing:q}))},randomUUID());
  const returnInput={reviewed:true,inventoryReturnReference:"Synthetic supplier inventory return"};
  assert.throws(()=>refundedSeatReturnInput({...returnInput,reviewed:false}));
  assert.throws(()=>refundedSeatReturnInput({...returnInput,inventoryReturnReference:"\n"}));
  await assert.rejects(returnRefundedTicketSeats(db as never,audit,{...actor,isSuperAdmin:false,permissions:["ticket.edit"]},seat.id,returnInput,randomUUID()),{status:403});
  const previousWriteFlag=process.env.BUSINESS_WRITES_DISABLED;
  try{process.env.BUSINESS_WRITES_DISABLED="true";await assert.rejects(returnRefundedTicketSeats(db as never,audit,actor,seat.id,returnInput,randomUUID()),{status:503});}
  finally{if(previousWriteFlag===undefined)delete process.env.BUSINESS_WRITES_DISABLED;else process.env.BUSINESS_WRITES_DISABLED=previousWriteFlag;}
  await assert.rejects(returnRefundedTicketSeats(db as never,audit,actor,seat.id,returnInput,randomUUID()),{status:409});
  await assert.rejects(db.ticketSeatBooking.update({where:{id:seat.id},data:{status:"RELEASED"}}),/verified refund evidence/);
  const groupOpen=(await settlements.candidates(cquery,actor)).rows;
  assert.equal(groupOpen.length,2);
  await settlements.post(actor,{...cquery,date:"2003-01-02",roe:"125",method:"BANK",reviewed:true,lines:groupOpen.map(r=>({lineId:r.lineId,reviewToken:r.reviewToken}))},randomUUID());
  for(const [index,ticket] of grouped.tickets.entries()){
    const preview=await refunds.preview(actor,"ticket",ticket.id);
    const body={date:"2003-01-03",reason:"Synthetic group ticket refund",method:"BANK",reviewed:true,supplierCreditReviewed:true,lines:preview.rows.map(r=>({allocationId:r.allocationId,reviewToken:r.reviewToken,customerFeeNative:"0.00",supplierFeeNative:"0.00",refundROE:"125"}))};
    if(index===0){
      const beforeJournals=await db.journalEntry.count({where:{sourceId:ticket.id}});
      const failedRefundAudit={log:async()=>{throw new Error("Synthetic grouped refund rollback");}} as unknown as AuditService;
      await assert.rejects(new ForeignInvoiceRefunds(db as never,seq,failedRefundAudit,acc).post(actor,"ticket",ticket.id,body,randomUUID()),/Synthetic grouped refund rollback/);
      assert.equal(await db.invoiceForeignRefund.count({where:{ticketSaleId:ticket.id}}),0);
      assert.equal(await db.journalEntry.count({where:{sourceId:ticket.id}}),beforeJournals);
      assert.equal((await db.ticketSale.findUniqueOrThrow({where:{id:ticket.id}})).status,"ISSUED");
    }
    const key=randomUUID(),results=await Promise.all([1,2,3,4].map(()=>refunds.post(actor,"ticket",ticket.id,body,key)));
    assert.equal(new Set(results.map(r=>r.id)).size,1);
    assert.equal((await db.ticketGroup.findUniqueOrThrow({where:{id:group.id}})).reservedSeats,2);
    assert.equal((await db.ticketSeatBooking.findUniqueOrThrow({where:{id:seat.id}})).status,"BOOKED");
    if(index===0)await assert.rejects(returnRefundedTicketSeats(db as never,audit,actor,seat.id,returnInput,randomUUID()),{status:409});
  }
  await assert.rejects(db.ticketSeatBooking.update({where:{id:seat.id},data:{status:"RELEASED"}}),/return proof/);
  const brokenAudit={log:async()=>{throw new Error("Synthetic seat return audit rollback");}} as unknown as AuditService;
  await assert.rejects(returnRefundedTicketSeats(db as never,brokenAudit,actor,seat.id,returnInput,randomUUID()),/Synthetic seat return audit rollback/);
  assert.equal((await db.ticketGroup.findUniqueOrThrow({where:{id:group.id}})).reservedSeats,2);
  assert.equal((await db.ticketSeatBooking.findUniqueOrThrow({where:{id:seat.id}})).status,"BOOKED");
  const returnKey=randomUUID(),returnRace=await Promise.all([
    ...[1,2,3,4].map(()=>returnRefundedTicketSeats(db as never,audit,actor,seat.id,returnInput,returnKey)),
    holdTicketSeats(db as never,seq,audit,actor,{groupId:group.id,customerId:customer.id,seats:1},randomUUID()),
  ]),returned=returnRace.slice(0,4),otherHold=returnRace[4];
  assert.ok(returned.every(r=>r.status==="RELEASED"));
  assert.doesNotMatch(JSON.stringify(returned),/fingerprint/);
  assert.equal((await db.ticketGroup.findUniqueOrThrow({where:{id:group.id}})).reservedSeats,1);
  assert.equal((await db.ticketSeatBooking.findUniqueOrThrow({where:{id:otherHold.id}})).status,"HELD");
  await changeTicketSeatBooking(db as never,audit,actor,otherHold.id,"release",randomUUID());
  assert.equal((await db.ticketGroup.findUniqueOrThrow({where:{id:group.id}})).reservedSeats,0);
  await assert.rejects(returnRefundedTicketSeats(db as never,audit,actor,seat.id,{...returnInput,inventoryReturnReference:"Changed"},returnKey),{status:409});
  await assert.rejects(returnRefundedTicketSeats(db as never,audit,actor,seat.id,returnInput,randomUUID()),{status:409});
  await assert.rejects(db.ticketSeatBooking.update({where:{id:seat.id},data:{status:"BOOKED"}}),/immutable/);
  const returnProof=await db.auditLog.findFirstOrThrow({where:{action:"RETURN_REFUNDED_TICKET_SEATS",entityId:seat.id}});
  await assert.rejects(db.auditLog.update({where:{id:returnProof.id},data:{after:{}}}),/immutable/);
  await assert.rejects(db.auditLog.delete({where:{id:returnProof.id}}),/immutable/);
  assert.equal(await db.invoiceForeignRefund.count({where:{ticketSaleId:{in:grouped.tickets.map(t=>t.id)}}}),2);
  // PKR group tickets: return only actual receipts, waive unpaid balances, then return inventory.
  const pkrGroup=await db.ticketGroup.create({data:{groupNumber:randomUUID(),supplierId:supplier.id,totalSeats:2,status:"OPEN"}});
  const pkrSeat=await holdTicketSeats(db as never,seq,audit,actor,{groupId:pkrGroup.id,customerId:customer.id,seats:2},randomUUID());
  await changeTicketSeatBooking(db as never,audit,actor,pkrSeat.id,"confirm",randomUUID());
  const pkrTickets=await postTicketVoucher(db as never,seq,acc,audit,actor,{date:common.date,branchId:branch.id,seatBookingId:pkrSeat.id,tickets:passengers.map(p=>({ticketNumber:randomUUID(),passengerId:p.id,customerId:customer.id,supplierId:supplier.id,cost:"50",net:"100"}))},randomUUID());
  const ordinaryReceipts=new ReceiptOperations(db as never,seq,audit,acc);
  const pkrReceipt=await ordinaryReceipts.create({customerId:customer.id,branchId:branch.id,ticketSaleId:pkrTickets.tickets[1].id,amount:"25",method:"CASH"},actor,randomUUID());
  await ordinaryReceipts.review(pkrReceipt.id,true,actor);
  const cancel=new PartialInvoiceCancellations(db as never,acc,audit);
  for(const [index,ticket] of pkrTickets.tickets.entries()){
    const review=await cancel.preview(actor,"ticket",ticket.id);
    const cancelled=await cancel.post(actor,"ticket",ticket.id,{reviewToken:review.reviewToken,date:new Date().toISOString().slice(0,10),reason:"Synthetic grouped PKR cancellation",method:"CASH",reviewed:true,supplierCreditReviewed:true,lines:review.payouts.map(p=>({id:p.id,roe:"1"}))},randomUUID());
    assert.equal(cancelled.amountPKR,index===0?"0.00":"25.00");
    assert.equal(cancelled.evidence.waivedPKR,index===0?"100.00":"75.00");
    assert.equal((await db.ticketGroup.findUniqueOrThrow({where:{id:pkrGroup.id}})).reservedSeats,2);
    if(index===0)await assert.rejects(returnRefundedTicketSeats(db as never,audit,actor,pkrSeat.id,returnInput,randomUUID()),{status:409});
  }
  await assert.rejects(db.ticketSeatBooking.update({where:{id:pkrSeat.id},data:{status:"RELEASED"}}),/return proof/);
  const pkrReturn=await returnRefundedTicketSeats(db as never,audit,actor,pkrSeat.id,returnInput,randomUUID());
  assert.equal(pkrReturn.status,"RELEASED");
  assert.equal((await db.ticketGroup.findUniqueOrThrow({where:{id:pkrGroup.id}})).reservedSeats,0);
  // A foreign group ticket can cancel after partial customer and supplier settlement.
  const partialSupplier=await db.supplier.create({data:{name:"Synthetic partial group supplier"}});
  const partialSupplierQuery={...squery,supplierId:partialSupplier.id};
  const partialGroup=await db.ticketGroup.create({data:{groupNumber:randomUUID(),supplierId:partialSupplier.id,totalSeats:1,status:"OPEN"}});
  const partialSeat=await holdTicketSeats(db as never,seq,audit,actor,{groupId:partialGroup.id,customerId:customer.id,seats:1},randomUUID());
  await changeTicketSeatBooking(db as never,audit,actor,partialSeat.id,"confirm",randomUUID());
  const partialTicket=(await postTicketVoucher(db as never,seq,acc,audit,actor,{date:common.date,branchId:branch.id,seatBookingId:partialSeat.id,tickets:[{ticketNumber:randomUUID(),passengerId:passengers[0].id,customerId:customer.id,supplierId:partialSupplier.id,cost:"750",net:"12500",foreignPricing:q}]},randomUUID())).tickets[0];
  const partialReceipts=new ForeignPartialReceipts(db as never,seq,audit,acc),partialPayments=new SupplierForeignPartials(db as never,seq,audit,acc);
  const partialCustomerRows=(await partialReceipts.candidates(cquery,actor)).rows;
  assert.equal(partialCustomerRows.length,1);
  await partialReceipts.post(actor,{customerId:customer.id,branchId:branch.id,lineId:partialCustomerRows[0].lineId,reviewToken:partialCustomerRows[0].reviewToken,date:"2003-01-02",nativeAmount:"50",roe:"150",method:"BANK",fxAccountId:gain.id,reviewed:true},randomUUID());
  const partialSupplierRows=(await partialPayments.candidates(partialSupplierQuery,actor)).rows;
  assert.equal(partialSupplierRows.length,1);
  await partialPayments.post(actor,{supplierId:partialSupplier.id,branchId:branch.id,lineId:partialSupplierRows[0].lineId,reviewToken:partialSupplierRows[0].reviewToken,date:"2003-01-02",nativeAmount:"6",roe:"80",method:"BANK",fxAccountId:loss.id,reviewed:true},randomUUID());
  const partialReview=await cancel.preview(actor,"ticket",partialTicket.id);
  assert.equal(partialReview.waivedPKR,"6250.00");
  const remainder=(await partialReceipts.candidates(cquery,actor)).rows[0];
  const cancellationBody={reviewToken:partialReview.reviewToken,date:"2003-01-03",reason:"Synthetic foreign group partial cancellation",method:"BANK",reviewed:true,supplierCreditReviewed:true,lines:partialReview.payouts.map(p=>({id:p.id,roe:"140",fxAccountId:loss.id}))};
  const financialRace=await Promise.allSettled([
    cancel.post(actor,"ticket",partialTicket.id,cancellationBody,randomUUID()),
    partialReceipts.post(actor,{customerId:customer.id,branchId:branch.id,lineId:remainder.lineId,reviewToken:remainder.reviewToken,date:"2003-01-02",nativeAmount:"50",roe:"150",method:"BANK",fxAccountId:gain.id,reviewed:true},randomUUID()),
  ]);
  assert.equal(financialRace.filter(r=>r.status==="fulfilled").length,1);
  if(financialRace[0].status==="fulfilled"){
    assert.equal(financialRace[0].value.amountPKR,"7000.00");
  }else{
    const refreshed=await cancel.preview(actor,"ticket",partialTicket.id);
    assert.equal(refreshed.waivedPKR,"0.00");
    const completed=await cancel.post(actor,"ticket",partialTicket.id,{...cancellationBody,reviewToken:refreshed.reviewToken,lines:refreshed.payouts.map(p=>({id:p.id,roe:"140",fxAccountId:loss.id}))},randomUUID());
    assert.equal(completed.amountPKR,"14000.00");
  }
  assert.equal((await db.ticketGroup.findUniqueOrThrow({where:{id:partialGroup.id}})).reservedSeats,1);
  await returnRefundedTicketSeats(db as never,audit,actor,partialSeat.id,returnInput,randomUUID());
  assert.equal((await db.ticketGroup.findUniqueOrThrow({where:{id:partialGroup.id}})).reservedSeats,0);
  const recoveredNominal=await reports.run("foreign-customer-ledger",{from:common.date,to:"2003-01-03",currency:"USD",partyId:customer.id});
  assert.equal(recoveredNominal.rows.at(-1)?.balance,"0.00");
  const recoverableNominal=await reports.run("foreign-supplier-ledger",{from:common.date,to:"2003-01-03",currency:"SAR",partyId:supplier.id});
  assert.equal(new Prisma.Decimal(String(recoverableNominal.rows.at(-1)?.balance)).abs().toFixed(2),"40.00");
  const groupedSupplierCredit=await reports.run("foreign-supplier-ledger",{from:common.date,to:"2003-01-03",currency:"SAR",partyId:partialSupplier.id});
  assert.equal(new Prisma.Decimal(String(groupedSupplierCredit.rows.at(-1)?.balance)).abs().toFixed(2),"6.00");
  // Full retained native customer fee is a valid zero-cash refund, not an outflow.
  const retained=await postServiceVoucher(db as never,seq,acc,audit,actor,{...common,foreignPricing:q,lines:[{description:"Synthetic retained fee",qty:1,cost:"750",unitPrice:"12500"}]},randomUUID(),"GENERAL");
  const open=(await settlements.candidates(cquery,actor)).rows;await settlements.post(actor,{...cquery,date:"2003-01-02",roe:"125",method:"CASH",reviewed:true,lines:open.map(r=>({lineId:r.lineId,reviewToken:r.reviewToken}))},randomUUID());
  const review=await refunds.preview(actor,"invoice",retained.id),flowBefore=await finance.cashFlow({from:"2003-01-03",to:"2003-01-03"});
  const full=await refunds.post(actor,"invoice",retained.id,{date:"2003-01-03",reason:"Synthetic full retained fee",method:"CASH",reviewed:true,supplierCreditReviewed:true,lines:review.rows.map(r=>({allocationId:r.allocationId,reviewToken:r.reviewToken,customerFeeNative:"100.00",supplierFeeNative:"0.00",refundROE:"125"}))},randomUUID());assert.equal(full.paidPKR,"0.00");assert.equal((await finance.cashFlow({from:"2003-01-03",to:"2003-01-03"})).outflows,flowBefore.outflows);
  // Full 100-unit invoice: quote multiplicity and once-per-unit refund rounding.
  const tiny={buying:{currency:"SAR",amount:"0.01",roe:"1.5"},selling:{currency:"USD",amount:"0.01",roe:"1.5"}};
  const hundred=await postPackageVoucher(db as never,seq,audit,acc,actor,{date:common.date,customerId:customer.id,components:[{kind:"HOTEL",description:"Synthetic refund boundary",qty:100,buying:"0.02",selling:"0.02",supplierId:supplier.id,foreignPricing:tiny}]},randomUUID());
  const hundredOpen=(await settlements.candidates(cquery,actor)).rows;assert.equal(hundredOpen.length,100);await settlements.post(actor,{...cquery,date:"2003-01-02",roe:"1.5",fxAccountId:loss.id,method:"BANK",reviewed:true,lines:hundredOpen.map(r=>({lineId:r.lineId,reviewToken:r.reviewToken}))},randomUUID());
  const hundredPreview=await refunds.preview(actor,"package",hundred.id);assert.equal(hundredPreview.rows.length,100);
  const boundary=await refunds.post(actor,"package",hundred.id,{date:"2003-01-03",reason:"Synthetic100unit refund",method:"BANK",reviewed:true,supplierCreditReviewed:true,lines:hundredPreview.rows.map(r=>({allocationId:r.allocationId,reviewToken:r.reviewToken,customerFeeNative:"0.00",supplierFeeNative:"0.00",refundROE:"1.5"}))},randomUUID());assert.equal(boundary.lines.length,100);assert.equal(boundary.paidPKR,"2.00");
 }finally{await db.$disconnect();}
});
