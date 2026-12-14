import assert from "node:assert/strict";
import test from "node:test";
import { verifiedForeignSettlement } from "./foreign-settlement";
const saved={id:"fs_"+"a".repeat(64),settlementNumber:"FXREC1",date:"2026-12-15T00:00:00.000Z",customer:"Customer",currency:"USD",roe:"150",method:"BANK",receivedCurrency:"PKR",nativeAmount:"100.00",bookedPKR:"12500.00",receivedPKR:"15000.00",gainPKR:"2500.00",lossPKR:"0.00",fxAccount:{code:"4998",name:"Settlement difference"},allocations:[{receiptId:"receipt",receiptNo:"REC1",source:"hotelBookingId",reference:"HOT1",nativeAmount:"100.00",bookedPKR:"12500.00",receivedPKR:"15000.00"}]};
test("saved settlement verifies actual cash separately from original invoice amount",()=>{assert.equal(verifiedForeignSettlement(saved).receivedPKR,"15000.00");});
test("settlement confirmation rejects swapped amounts, incomplete evidence and duplicate receipts",()=>{
 for(const value of [{...saved,receivedPKR:"12500.00"},{...saved,roe:"100"},{...saved,gainPKR:undefined},{...saved,fxAccount:null},{...saved,allocations:[...saved.allocations,...saved.allocations]},{...saved,allocations:[{...saved.allocations[0],nativeAmount:"99.00"}]}]) assert.throws(()=>verifiedForeignSettlement(value));
});
