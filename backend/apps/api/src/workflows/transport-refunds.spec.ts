import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { transportRefundInput, refundTransportInvoice, recoverTransportRefund } from "./transport-refunds";

const line = { bookingId: "trip",paid: "0.20",cost: "0.12",customerFee: "0.02",supplierFee: "0.03" };
const valid = { reason: " Reviewed customer refund ",method: "BANK",reviewed: true,supplierCreditReviewed: true,lines: [line] };
test("transport refunds require reviewed exact per-trip amounts and an explicit payout method", () => {
  const parsed = transportRefundInput(valid); assert.equal(parsed.reason,"Reviewed customer refund"); assert.equal(parsed.lines[0].paid,"0.20");
  assert.deepEqual(transportRefundInput({ ...valid,lines: [{ ...line,bookingId: "z" },{ ...line,bookingId: "a" }] }).lines.map(row => row.bookingId),["a","z"]);
  for (const raw of [null,{ ...valid,method: "CARD" },{ ...valid,reviewed: false },{ ...valid,supplierCreditReviewed: false },{ ...valid,refundAmount: "1" },{ ...valid,lines: [line,line] },{ ...valid,lines: [{ ...line,paid: 0.2 }] },{ ...valid,lines: [{ ...line,customerFee: "-0.01" }] },{ ...valid,lines: [{ ...line,supplierFee: "0.001" }] },{ ...valid,lines: [{ ...line,bookingId: "bad/id" }] },{ ...valid,reason: "x\u0000" }]) assert.throws(() => transportRefundInput(raw));
});
test("scoped staff cannot create or recover a paid transport refund", async () => {
  const actor = { isSuperAdmin: false,permissions: ["account.reverse","transport.edit"] } as never;
  await assert.rejects(refundTransportInvoice({} as never,{} as never,{} as never,actor,"invoice",valid,"key"),{ status: 403 });
  await assert.rejects(recoverTransportRefund({} as never,actor,"invoice","key"),{ status: 403 });
});
