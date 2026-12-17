import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import {randomUUID} from "node:crypto";
import {PrismaClient,Prisma} from "@prisma/client";
import {SupplierForeignSettlements} from "./supplier-foreign-settlements";
import {postPackageVoucher} from "../umrah/package-vouchers";
import {postServiceVoucher} from "./service-vouchers";
import {postTransportInvoice} from "../workflows/transport-invoices";
import {postTicketVoucher} from "../workflows/ticket-vouchers";
import {ReservationService} from "../reservation/reservation.service";
import {AccountingService} from "./accounting.service";
import {SequenceService} from "../common/sequence.service";
import {AuditService} from "../common/audit.service";
import {FinanceController} from "./finance.controller";
import {ReportsService} from "../reports/reports.service";
import type {AuthUser} from "../auth/auth.types";

test("PG17 supplier native settlement: actual cash, six source families, immutable evidence and atomic retries",{skip:!process.env.ZAT_SYNTHETIC_DATABASE_URL},async()=>{
 const url=new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);assert.equal(url.hostname,"127.0.0.1");assert.match(url.pathname,/^\/zat_synthetic_[a-z0-9_]+$/);const db=new PrismaClient({datasourceUrl:url.toString()});
 try{
  for(const [code,type] of [["1100","ASSET"],["1200","ASSET"],["1300","ASSET"],["2100","LIABILITY"],["4100","REVENUE"],["4200","REVENUE"],["4300","REVENUE"],["4400","REVENUE"],["4500","REVENUE"],["4600","REVENUE"],["5100","EXPENSE"],["4997","REVENUE"],["5997","EXPENSE"]] as const)await db.chartOfAccount.upsert({where:{code},update:{},create:{code,type,name:"Synthetic supplier settlement account"}});
  const tag=randomUUID(),branch=await db.branch.create({data:{code:tag,name:"Synthetic supplier settlement branch"}}),user=await db.user.create({data:{username:tag,email:tag+"@example.invalid",fullName:"Synthetic supplier operator",passwordHash:"invalid"}}),customer=await db.customer.create({data:{customerNumber:tag,fullName:"Synthetic customer",branchId:branch.id}}),supplier=await db.supplier.create({data:{name:"Synthetic supplier"}}),hotel=await db.hotel.create({data:{hotelNumber:tag,name:"Synthetic hotel",city:"Makkah",country:"Saudi Arabia"}});
  const actor={id:user.id,isSuperAdmin:true,defaultBranchId:branch.id} as AuthUser,seq=new SequenceService(db as never),audit=new AuditService(db as never),acc=new AccountingService(db as never,seq,audit),service=new SupplierForeignSettlements(db as never,seq,audit,acc),hotels=new ReservationService(db as never,seq,audit,acc),reports=new ReportsService(db as never,acc),finance=new FinanceController(db as never,seq,audit,acc);
  const loss=await db.chartOfAccount.findUniqueOrThrow({where:{code:"5997"}}),gain=await db.chartOfAccount.findUniqueOrThrow({where:{code:"4997"}}),q={buying:{currency:"SAR",amount:"10",roe:"75"},selling:{currency:"USD",amount:"100",roe:"125"}};
  const make=()=>hotels.createInvoice(actor,{date:"2066-01-01",customerId:customer.id,stays:[{hotelId:hotel.id,supplierId:supplier.id,checkIn:"2066-02-01",nights:1,rooms:1,occupancy:2,foreignNightlyPricing:q}]},randomUUID());
  const invoice=await make(),query={supplierId:supplier.id,branchId:branch.id,currency:"SAR"};let candidates=await service.candidates(query,actor);assert.equal(candidates.rows.length,1);
  const body={...query,date:"2066-01-02",roe:"80",method:"BANK",fxAccountId:loss.id,reviewed:true,lines:candidates.rows.map(r=>({lineId:r.lineId,reviewToken:r.reviewToken}))},before=await finance.cashFlow({from:body.date,to:body.date});
  const values=await Promise.all(Array.from({length:4},()=>service.post(actor,body,"supplier-key-"+tag)));assert.equal(new Set(values.map(v=>v.id)).size,1);const saved=values[0];assert.equal(saved.bookedPKR,"750.00");assert.equal(saved.paidPKR,"800.00");assert.equal(saved.lossPKR,"50.00");
  assert.equal((await db.payment.findUniqueOrThrow({where:{id:saved.paymentId}})).amount.toFixed(2),"800.00");const flow=await finance.cashFlow({from:body.date,to:body.date});assert.equal(new Prisma.Decimal(flow.outflows).minus(before.outflows).toFixed(2),"800.00");
  const ledger=await reports.run("foreign-supplier-ledger",{from:"2066-01-01",to:body.date,currency:"SAR",partyId:supplier.id});assert.equal(ledger.rows.at(-1)?.balance,"0.00");
  assert.deepEqual(await service.submission(actor,"supplier-key-"+tag),saved);await assert.rejects(service.post(actor,{...body,roe:"81"},"supplier-key-"+tag),{status:409});await assert.rejects(service.post(actor,body,randomUUID()),{status:409});await assert.rejects(service.candidates(query,{...actor,isSuperAdmin:false}),{status:403});
  await assert.rejects(db.supplierForeignSettlement.delete({where:{id:saved.id}}));await assert.rejects(db.payment.update({where:{id:saved.paymentId},data:{amount:"1"}}));await assert.rejects(db.journalLine.update({where:{id:candidates.rows[0].lineId},data:{credit:"1"}}));await assert.rejects(db.hotelBooking.update({where:{id:invoice.id},data:{cancelledAt:new Date()}}));
  // Same branch's unallocated legacy payments cannot be guessed into an original currency.
  const legacy=await db.supplier.create({data:{name:"Synthetic unallocated supplier"}});await acc.postPayment({userId:actor.id,supplierId:legacy.id,branchId:branch.id,amount:"1",method:"CASH",sourceId:randomUUID(),module:"accounts"});await assert.rejects(service.candidates({...query,supplierId:legacy.id},actor),{status:409});
  await make();candidates=await service.candidates(query,actor);const next={...body,lines:candidates.rows.map(r=>({lineId:r.lineId,reviewToken:r.reviewToken}))};const counts=async()=>[await db.payment.count(),await db.journalEntry.count(),await db.supplierForeignSettlement.count()];const countBefore=await counts();
  await assert.rejects(new SupplierForeignSettlements(db as never,seq,{log:async()=>{throw Error("Synthetic audit failure");}} as never,acc).post(actor,next,randomUUID()));assert.deepEqual(await counts(),countBefore);
  for(const change of [{...next,date:"2065-12-31"},{...next,fxAccountId:gain.id},{...next,lines:[{...next.lines[0],reviewToken:"0".repeat(64)}]}])await assert.rejects(service.post(actor,change,randomUUID()));
  const originalFlag=process.env.BUSINESS_WRITES_DISABLED;process.env.BUSINESS_WRITES_DISABLED="true";await assert.rejects(service.post(actor,next,randomUUID()),{status:503});if(originalFlag===undefined)delete process.env.BUSINESS_WRITES_DISABLED;else process.env.BUSINESS_WRITES_DISABLED=originalFlag;
  await service.post(actor,next,randomUUID());
  // One hundred identical quote units retain multiplicity and cumulative rounding.
  const tiny={buying:{currency:"SAR",amount:"0.01",roe:"1.5"},selling:{currency:"USD",amount:"0.01",roe:"1.5"}};await postPackageVoucher(db as never,seq,audit,acc,actor,{date:"2066-01-01",customerId:customer.id,components:[{kind:"HOTEL",description:"Synthetic units",qty:100,buying:"0.02",selling:"0.02",supplierId:supplier.id,foreignPricing:tiny}]},randomUUID());
  const units=(await service.candidates(query,actor)).rows;assert.equal(units.length,100);const pack=await service.post(actor,{...body,roe:"1.5",fxAccountId:gain.id,lines:units.map(r=>({lineId:r.lineId,reviewToken:r.reviewToken}))},randomUUID());assert.equal(pack.allocations.length,100);assert.equal(pack.bookedPKR,"2.00");assert.equal(pack.paidPKR,"1.50");assert.equal(pack.gainPKR,"0.50");
  const common={date:"2066-01-01",customerId:customer.id,supplierId:supplier.id};
  await postServiceVoucher(db as never,seq,acc,audit,actor,{...common,foreignPricing:q,lines:[{description:"Synthetic general",qty:1,cost:"750",unitPrice:"12500"}]},randomUUID(),"GENERAL");
  await postServiceVoucher(db as never,seq,acc,audit,actor,{...common,lines:[{description:"Synthetic visa",qty:1,cost:"750",unitPrice:"12500",foreignPricing:q,visaDetails:{fullName:"Synthetic passenger",passportNo:"SYNSUP",country:"Synthetic"}}]},randomUUID(),"VISA");
  await postTransportInvoice(db as never,seq,acc,audit,actor,{date:common.date,trips:[{customerId:customer.id,supplierId:supplier.id,pickup:"Synthetic airport",dropoff:"Synthetic hotel",tripDate:"2066-02-01",tripTime:"10:00",paxCount:1,cost:"750",sellingPrice:"12500",foreignPricing:q}]},randomUUID());
  await postTicketVoucher(db as never,seq,acc,audit,actor,{date:common.date,branchId:branch.id,tickets:[{ticketNumber:randomUUID(),customerId:customer.id,supplierId:supplier.id,net:"12500",cost:"750",foreignPricing:q}]},randomUUID());
  const families=(await service.candidates(query,actor)).rows;assert.equal(families.length,4);const all=await service.post(actor,{...body,roe:"75",fxAccountId:undefined,lines:families.map(r=>({lineId:r.lineId,reviewToken:r.reviewToken}))},randomUUID());assert.equal(all.bookedPKR,"3000.00");assert.equal(all.paidPKR,"3000.00");assert.equal((await service.candidates(query,actor)).rows.length,0);
 }finally{await db.$disconnect();}
});
