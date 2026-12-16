import assert from "node:assert/strict";
import test from "node:test";
import {foreignTransportRefundInput} from "./foreign-transport-refund-input";
const line={bookingId:"booking",reviewToken:"a".repeat(64),customerFeeNative:"1.00",supplierFeeNative:"0.00",refundROE:"150.00"};
const body={date:"2001-01-02",reason:" Agreed cancellation ",method:"BANK",reviewed:true,supplierCreditReviewed:true,lines:[line]};
test("foreign transport refund retains explicit reviewed native fees and canonical payout rate",()=>{const result=foreignTransportRefundInput(body);assert.equal(result.reason,"Agreed cancellation");assert.equal(result.lines[0].refundROE,"150");assert.equal(result.lines[0].differenceAccountId,null);});
test("foreign transport refund refuses fabricated prices, missing review and duplicate trips",()=>{for(const value of [{...body,receivedPKR:"1"},{...body,reviewed:false},{...body,supplierCreditReviewed:false},{...body,lines:[line,line]},{...body,lines:[{...line,originalQuotation:{}}]},{...body,date:"9999-01-01"},{...body,lines:[{...line,customerFeeNative:"0.001"}]}])assert.throws(()=>foreignTransportRefundInput(value));});
