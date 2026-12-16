import assert from "node:assert/strict";
import test from "node:test";
import type { AuthUser } from "../auth/auth.types";
import { foreignSettlementInput, foreignSettlementFingerprint, foreignSettlementAuthority, foreignSettlementDay } from "./foreign-settlement-input";
const token = "a".repeat(64);
const body = {date:"2026-12-15",customerId:"customer",branchId:"branch",currency:"USD",roe:"80.000",method:"BANK",reviewed:true,lines:[{lineId:"b",reviewToken:token},{lineId:"a",reviewToken:token}]};
test("settlement input canonicalizes rates and original IDs before hashing",()=>{
 const first=foreignSettlementInput(body),second=foreignSettlementInput({...body,roe:"80",lines:[...body.lines].reverse()});
 assert.equal(first.roe,"80"); assert.deepEqual(first,second); assert.equal(foreignSettlementFingerprint(first),foreignSettlementFingerprint(second));
});
test("settlement rejects partial amounts, fabricated prices, duplicate lines and invalid days",()=>{
 for(const value of [{...body,amount:"1"},{...body,reviewed:false},{...body,currency:"PKR"},{...body,lines:[body.lines[0],body.lines[0]]},{...body,lines:[{...body.lines[0],amount:"1"}]},{...body,lines:Array.from({length:101},(_,i)=>({lineId:String(i),reviewToken:token}))}]) assert.throws(()=>foreignSettlementInput(value));
 for(const day of ["2026-02-30","0000-01-01","2026-12-15T12:00:00Z"]) assert.throws(()=>foreignSettlementDay(day));
 assert.equal(foreignSettlementInput({...body,lines:Array.from({length:100},(_,i)=>({lineId:String(i),reviewToken:token}))}).lines.length,100);
});
test("global authority and temporary receipt write stop are enforced",()=>{
 assert.throws(()=>foreignSettlementAuthority({isSuperAdmin:false} as AuthUser),{status:403});
 const before=process.env.RECEIPT_WRITES_DISABLED;
 try {process.env.RECEIPT_WRITES_DISABLED="true"; assert.throws(()=>foreignSettlementAuthority({isSuperAdmin:true} as AuthUser,true),{status:503}); foreignSettlementAuthority({isSuperAdmin:true} as AuthUser);}
 finally {if(before===undefined) delete process.env.RECEIPT_WRITES_DISABLED; else process.env.RECEIPT_WRITES_DISABLED=before;}
});
