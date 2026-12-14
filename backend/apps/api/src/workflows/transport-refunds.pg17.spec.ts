import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { refundTransportInvoice, recoverTransportRefund } from "./transport-refunds";
import { postTransportInvoice, transportInvoiceDetails } from "./transport-invoices";
import { AccountingService } from "../finance/accounting.service";
import { ReceiptOperations } from "../finance/receipt-operations";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { PdfController } from "../documents/documents.controller";
import { DocumentPdfService } from "../documents/document-pdf.service";
import type { AuthUser } from "../auth/auth.types";

test("PG17 paid transport refunds retain explicit fees, verified history and atomic cancellation", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async t => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!); assert.equal(url.hostname,"127.0.0.1"); assert.match(url.pathname,/^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    for (const [code,type] of [["1100","ASSET"],["1200","ASSET"],["1300","ASSET"],["2100","LIABILITY"],["4400","REVENUE"],["5100","EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code },update: {},create: { code,name: "Synthetic transport refund account",type } });
    const tag = randomUUID(), branch = await db.branch.create({ data: { code: tag,name: "Synthetic refund branch" } });
    const staff = await db.user.create({ data: { username: tag,email: tag + "@example.invalid",fullName: "Synthetic refund operator",passwordHash: "invalid" } });
    const user = { id: staff.id,isSuperAdmin: true,defaultBranchId: branch.id,branchIds: [branch.id] } as AuthUser;
    const customers = await Promise.all([0,1].map(() => db.customer.create({ data: { customerNumber: randomUUID(),fullName: "Synthetic refund customer",branchId: branch.id } })));
    const suppliers = await Promise.all([0,1].map(() => db.supplier.create({ data: { name: "Synthetic refund supplier" } })));
    const audit = new AuditService(db as never), seq = new SequenceService(db as never), accounting = new AccountingService(db as never,seq,audit), receipts = new ReceiptOperations(db as never,seq,audit,accounting);
    const make = (large = false) => postTransportInvoice(db as never,seq,accounting,audit,user,{ date: "2001-01-01",trips: [0,1].map(index => ({ customerId: customers[index].id,supplierId: suppliers[index].id,pickup: "Synthetic airport",dropoff: "Synthetic hotel",tripDate: "2056-01-02",tripTime: "10:00",paxCount: 1,cost: large && index ? "987654.32" : "0.12",sellingPrice: large && index ? "2000000.11" : "0.31" })) },randomUUID());
    const terms = async (invoiceId: string, fees = false) => {
      const invoice = await transportInvoiceDetails(db as never,user,invoiceId);
      return { reason: "Synthetic agreed cancellation",method: "BANK",reviewed: true,supplierCreditReviewed: true,lines: invoice.bookings.map((row,index) => ({ bookingId: row.id,paid: row.paid.toFixed(2),cost: row.cost.toFixed(2),customerFee: fees ? index ? "123.45" : "0.02" : "0.00",supplierFee: fees ? index ? "98765.43" : "0.03" : "0.00" })) };
    };
    const receive = async (bookingId: string, amount: string, review = true) => { const row = await receipts.create({ transportBookingId: bookingId,amount,method: "CASH" },user,randomUUID()); if (review) await receipts.review(row.id,true,user); return row; };
    const counts = async () => ({ records: await db.transportCancellationRecord.count(),lines: await db.transportCancellationLine.count(),links: await db.transportCancellationJournalLink.count(),journals: await db.journalEntry.count(),journalLines: await db.journalLine.count(),payments: await db.payment.count(),audits: await db.auditLog.count() });
    const invoice = await make(true); await receive(invoice.bookings[0].id,"0.20"); await receive(invoice.bookings[1].id,"1234567.89");
    const input = await terms(invoice.id,true), key = randomUUID(), beforePayments = await db.payment.count();
    const results = await Promise.all(Array.from({ length: 4 },() => refundTransportInvoice(db as never,accounting,audit,user,invoice.id,input,key)));
    assert.ok(results.every(row => row.cancellation?.settlement && row.bookings.every(booking => booking.status === "CANCELLED")));
    const stored = await db.transportCancellationRecord.findUniqueOrThrow({ where: { invoiceId: invoice.id },include: { lines: { include: { journals: true },orderBy: { bookingId: "asc" } } } });
    assert.equal(stored.lines.length,2); assert.deepEqual(stored.lines.map(row => row.refundAmount.toFixed(2)),["0.18","1234444.44"]);
    assert.deepEqual(stored.lines.map(row => row.originalPaid.toFixed(2)),["0.20","1234567.89"]);
    assert.equal(await db.payment.count(),beforePayments);
    const journals = await db.journalEntry.findMany({ where: { module: "transport",sourceId: { in: invoice.bookings.map(row => row.id) } },include: { lines: true } });
    for (const entry of journals) assert.equal(entry.lines.reduce((sum,row) => sum.plus(row.debit).minus(row.credit),new Prisma.Decimal(0)).toFixed(2),"0.00");
    for (const booking of invoice.bookings) {
      const party = journals.filter(row => row.sourceId === booking.id).flatMap(row => row.lines).filter(line => line.partyType === "customer");
      assert.equal(party.reduce((sum,row) => sum.plus(row.debit).minus(row.credit),new Prisma.Decimal(0)).toFixed(2),"0.00");
    }
    const recovered = await recoverTransportRefund(db as never,user,invoice.id,key); assert.equal(recovered.cancellation?.settlement?.lines.length,2);
    const finalCounts = await counts();
    await assert.rejects(refundTransportInvoice(db as never,accounting,audit,user,invoice.id,{ ...input,reason: "Changed" },key),{ status: 409 });
    await assert.rejects(refundTransportInvoice(db as never,accounting,audit,user,invoice.id,input,randomUUID()),{ status: 409 });
    await assert.rejects(receipts.create({ transportBookingId: invoice.bookings[0].id,amount: "0.01",method: "CASH" },user,randomUUID()),{ status: 400 });
    assert.deepEqual(await counts(),finalCounts);

    await t.test("customer PDF includes refund amounts only in priced mode and never supplier charges", async () => {
      for (const mode of ["INCLUDED","EXCLUDED"] as const) {
        const output: string[] = [], doc = { fontSize: () => doc,text: (value: string) => { output.push(value); return doc; } };
        const pdf = new DocumentPdfService({} as never), renderer = { parseMode: pdf.parseMode.bind(pdf),customerLines: pdf.customerLines.bind(pdf),writeKV: (_doc: unknown,rows: [string,string][]) => output.push(...rows.flat()),pipeA4: (_res: unknown,_name: string,_mode: string,draw: (doc: unknown) => void) => draw(doc) };
        await new PdfController(db as never,renderer as never).transportInvoice(invoice.id,mode,{} as never,{ user } as never);
        assert.ok(output.some(row => row.includes("CANCELLED"))); assert.equal(output.includes("1234444.44"),mode === "INCLUDED"); assert.equal(output.includes("123.45"),mode === "INCLUDED");
        for (const secret of ["987654.32","98765.43"]) assert.ok(output.every(row => !row.includes(secret)));
      }
    });
    await t.test("durable proof fails closed after reason, receipt or source-status tampering", async () => {
      await db.transportCancellationRecord.update({ where: { id: stored.id },data: { reason: "Tampered" } });
      await assert.rejects(transportInvoiceDetails(db as never,user,invoice.id),{ status: 409 });
      await db.transportCancellationRecord.update({ where: { id: stored.id },data: { reason: stored.reason } });
      await db.transportCancellationLine.update({ where: { id: stored.lines[0].id },data: { receiptIds: ["missing"] } });
      await assert.rejects(transportInvoiceDetails(db as never,user,invoice.id),{ status: 409 });
      await db.transportCancellationLine.update({ where: { id: stored.lines[0].id },data: { receiptIds: stored.lines[0].receiptIds } });
      await db.transportBooking.update({ where: { id: invoice.bookings[0].id },data: { status: "Reserved" } });
      await assert.rejects(transportInvoiceDetails(db as never,user,invoice.id),{ status: 409 });
      await db.transportBooking.update({ where: { id: invoice.bookings[0].id },data: { status: "CANCELLED" } });
      const refundJournal = stored.lines[0].journals.find(row => row.role === "REFUND")!;
      await assert.rejects(db.journalEntry.delete({ where: { id: refundJournal.journalId } }));
      assert.ok((await transportInvoiceDetails(db as never,user,invoice.id)).cancellation?.settlement);
    });
    await t.test("unreviewed receipts, stale review and invalid fees do not write cancellation records", async () => {
      const next = await make(), receipt = await receive(next.bookings[0].id,"0.20",false), body = await terms(next.id), before = await counts();
      await assert.rejects(refundTransportInvoice(db as never,accounting,audit,user,next.id,body,randomUUID()),{ status: 409 }); assert.deepEqual(await counts(),before);
      await receipts.review(receipt.id,true,user); const reviewedCounts = await counts();
      await assert.rejects(refundTransportInvoice(db as never,accounting,audit,user,next.id,{ ...body,lines: body.lines.map((line,index) => index ? line : { ...line,paid: "0.19" }) },randomUUID()),{ status: 409 });
      await assert.rejects(refundTransportInvoice(db as never,accounting,audit,user,next.id,{ ...body,lines: body.lines.map((line,index) => index ? line : { ...line,customerFee: "0.21" }) },randomUUID()),{ status: 400 });
      assert.deepEqual(await counts(),reviewedCounts);
    });
    await t.test("audit failure and inactive payout account roll back all offsets, refund records and trip status", async () => {
      const next = await make(); await receive(next.bookings[0].id,"0.10"); const body = await terms(next.id), before = await counts();
      const broken = { log: async (entry: Parameters<AuditService["log"]>[0]) => { if (entry.action === "CANCEL_AND_REFUND_TRANSPORT") throw new Error("Synthetic refund audit failure"); return audit.log(entry); } } as AuditService;
      await assert.rejects(refundTransportInvoice(db as never,accounting,broken,user,next.id,body,randomUUID()),/Synthetic refund audit failure/); assert.deepEqual(await counts(),before);
      const bank = await db.chartOfAccount.findUniqueOrThrow({ where: { code: "1200" } });
      try { await db.chartOfAccount.update({ where: { id: bank.id },data: { status: "INACTIVE" } }); await assert.rejects(refundTransportInvoice(db as never,accounting,audit,user,next.id,body,randomUUID()),{ status: 400 }); assert.deepEqual(await counts(),before); }
      finally { await db.chartOfAccount.update({ where: { id: bank.id },data: { status: bank.status } }); }
      assert.ok((await transportInvoiceDetails(db as never,user,next.id)).bookings.every(row => row.status === "Reserved"));
    });
    await t.test("receipt/refund race serializes on the booking and cannot refund unreviewed new money", async () => {
      const next = await make(); await receive(next.bookings[0].id,"0.10"); const body = await terms(next.id);
      const result = await Promise.allSettled([refundTransportInvoice(db as never,accounting,audit,user,next.id,body,randomUUID()),receipts.create({ transportBookingId: next.bookings[0].id,amount: "0.01",method: "CASH" },user,randomUUID())]);
      assert.ok(result.some(row => row.status === "rejected"));
      const record = await db.transportCancellationRecord.findUnique({ where: { invoiceId: next.id },include: { lines: true } });
      if (record) { assert.equal(result[1].status,"rejected"); assert.equal(record.lines.find(row => row.bookingId === next.bookings[0].id)?.refundAmount.toFixed(2),"0.10"); }
      else { assert.equal(result[0].status,"rejected"); assert.equal((await db.transportBooking.findUniqueOrThrow({ where: { id: next.bookings[0].id } })).paid.toFixed(2),"0.11"); }
    });
    const security = await db.$queryRaw<{ name: string; rls: boolean; private: boolean }[]>`SELECT c.relname AS name,c.relrowsecurity AS rls,NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee=0) AS private FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('TransportCancellationRecord','TransportCancellationLine','TransportCancellationJournalLink')`;
    assert.equal(security.length,3); assert.ok(security.every(row => row.rls && row.private));
  } finally { await db.$disconnect(); }
});
