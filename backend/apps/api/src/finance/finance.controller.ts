import { Prisma } from "@prisma/client";
import { invoiceLines, sumMoney } from "./invoice-lines";
import { PaymentOperations, paymentSubmissionId, type PaymentInput } from "./payment-operations";
import { money, type MoneyInput } from "./money";
import { GlobalFinanceGuard } from "../auth/global-finance.guard";
import { ReceiptOperations, receiptBatchDetails, receiptSubmissionId, type ReceiptInput } from "./receipt-operations";
import { accountDirectory } from "./account-directory";
import { manualVoucherHistory } from "./manual-voucher-history";
import { BadRequestException, NotFoundException, Body, Controller, Get, Header, Headers, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { PrismaService } from "../common/prisma.service";
import { SequenceService } from "../common/sequence.service";
import { AuditService } from "../common/audit.service";
import { JwtAuthGuard } from "../auth/jwt.guard";
import { PermissionGuard, RequirePermission } from "../auth/permission.guard";
import { AuthUser } from "../auth/auth.types";
import { AccountingService } from "./accounting.service";
import { postBankVoucher, postCashVoucher, postManualVoucher } from "./manual-vouchers";
import { submissionId } from "../common/submission-id";
import { postServiceVoucher } from "./service-vouchers";
import { readVisaLineQuotations } from "./visa-line-quotations";
import { ForeignSettlements } from "./foreign-settlements";
import { ForeignInvoiceRefunds } from "../workflows/foreign-invoice-refunds";
import { SupplierForeignSettlements } from "./supplier-foreign-settlements";
import { SupplierForeignPartials } from "./supplier-foreign-partials";
import { ForeignPartialReceipts } from "./foreign-partial-receipts";
import { SupplierCreditReceipts } from "./supplier-credit-receipts";
import { financialActionHistory, financialAuthority } from "./financial-action-proof";
import { PartialInvoiceCancellations } from "../workflows/partial-invoice-cancellations";

@Controller("v1/finance")
@UseGuards(JwtAuthGuard, PermissionGuard, GlobalFinanceGuard)
export class FinanceController {
  constructor(
    private prisma: PrismaService,
    private seq: SequenceService,
    private audit: AuditService,
    private accounting: AccountingService,
  ) {}

  @Get("account-directory")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  accountDirectory(@Query() q: Record<string, string>, @Req() req: Request & { user: AuthUser }) {
    return accountDirectory(this.prisma, req.user, q);
  }

  @Get("vouchers/history")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  voucherHistory(@Query() q: Record<string, string>, @Req() req: Request & { user: AuthUser }) {
    return manualVoucherHistory(this.prisma, req.user, q);
  }

  private async account(code: string) {
    return this.accounting.accountByCode(code);
  }

  private get foreignSettlements() { return new ForeignSettlements(this.prisma, this.seq, this.audit, this.accounting); }
  private get supplierCreditReceipts() { return new SupplierCreditReceipts(this.prisma, this.accounting, this.audit); }
  private get partialCancellations() { return new PartialInvoiceCancellations(this.prisma, this.accounting, this.audit); }
  @Get("supplier-credit-receipts")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("report.view")
  supplierCreditHistory(@Query() query: { page?: string }, @Req() req: Request & { user: AuthUser }) { financialAuthority(req.user); return financialActionHistory(this.prisma, "SUPPLIER_CREDIT_RECEIPT", query.page); }
  @Get("partial-invoice-cancellations")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("report.view")
  partialCancellationHistory(@Query() query: { page?: string }, @Req() req: Request & { user: AuthUser }) { financialAuthority(req.user); return financialActionHistory(this.prisma, "CANCEL_PARTIAL_INVOICE", query.page); }
  @Get("supplier-credit-receipts/candidates")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("report.view")
  supplierCreditCandidates(@Query() query: { supplierId?: string; branchId?: string; currency?: string }, @Req() req: Request & { user: AuthUser }) { return this.supplierCreditReceipts.candidates(req.user, query); }
  @Post("supplier-credit-receipts")
  @RequirePermission("account.post")
  supplierCreditPost(@Body() body: unknown, @Headers("idempotency-key") key: string | undefined, @Req() req: Request & { user: AuthUser }) { return this.supplierCreditReceipts.post(req.user, body, key); }
  @Get("supplier-credit-receipts/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("report.view")
  supplierCreditSubmission(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) { return this.supplierCreditReceipts.submission(req.user, key); }
  @Get("supplier-credit-receipts/:id")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("report.view")
  supplierCreditDetails(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) { return this.supplierCreditReceipts.details(req.user, id); }
  @Get("partial-invoice-cancellations/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("report.view")
  partialCancellationSubmission(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) { return this.partialCancellations.submission(req.user, key); }
  @Get("partial-invoice-cancellations/:kind/:sourceId/preview")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("report.view")
  partialCancellationPreview(@Param("kind") kind: string, @Param("sourceId") id: string, @Req() req: Request & { user: AuthUser }) { return this.partialCancellations.preview(req.user, kind, id); }
  @Post("partial-invoice-cancellations/:kind/:sourceId")
  @RequirePermission("account.post")
  partialCancellationPost(@Param("kind") kind: string, @Param("sourceId") id: string, @Body() body: unknown, @Headers("idempotency-key") key: string | undefined, @Req() req: Request & { user: AuthUser }) { return this.partialCancellations.post(req.user, kind, id, body, key); }
  @Get("partial-invoice-cancellations/:id")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("report.view")
  partialCancellationDetails(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) { return this.partialCancellations.details(req.user, id); }
  private get foreignPartialReceipts() { return new ForeignPartialReceipts(this.prisma, this.seq, this.audit, this.accounting); }
  @Get("foreign-partial-receipts/candidates")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.post")
  partialReceiptCandidates(@Query() query: { customerId?: string; branchId?: string; currency?: string }, @Req() req: Request & { user: AuthUser }) { return this.foreignPartialReceipts.candidates(query, req.user); }
  @Post("foreign-partial-receipts")
  @RequirePermission("account.post")
  partialReceiptPost(@Body() body: unknown, @Headers("idempotency-key") key: string | undefined, @Req() req: Request & { user: AuthUser }) { return this.foreignPartialReceipts.post(req.user, body, key); }
  @Get("foreign-partial-receipts/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  partialReceiptSubmission(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) { return this.foreignPartialReceipts.submission(req.user, key); }
  @Get("foreign-partial-receipts/:id")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  partialReceiptDetails(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) { return this.foreignPartialReceipts.details(req.user, id); }
  @Get("foreign-partial-receipts")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  partialReceiptHistory(@Query() query: { page?: string }, @Req() req: Request & { user: AuthUser }) { return this.foreignPartialReceipts.history(req.user, query); }
  private get supplierForeignPartials() { return new SupplierForeignPartials(this.prisma, this.seq, this.audit, this.accounting); }
  @Get("supplier-foreign-partials/candidates")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.post")
  supplierPartialCandidates(@Query() query: { supplierId?: string; branchId?: string; currency?: string }, @Req() req: Request & { user: AuthUser }) { return this.supplierForeignPartials.candidates(query, req.user); }
  @Post("supplier-foreign-partials")
  @RequirePermission("account.post")
  supplierPartialPost(@Body() body: unknown, @Headers("idempotency-key") key: string | undefined, @Req() req: Request & { user: AuthUser }) { return this.supplierForeignPartials.post(req.user, body, key); }
  @Get("supplier-foreign-partials/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  supplierPartialSubmission(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) { return this.supplierForeignPartials.submission(req.user, key); }
  @Get("supplier-foreign-partials/:id")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  supplierPartialDetails(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) { return this.supplierForeignPartials.details(req.user, id); }
  @Get("supplier-foreign-partials")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  supplierPartialHistory(@Query() query: { page?: string }, @Req() req: Request & { user: AuthUser }) { return this.supplierForeignPartials.history(req.user, query); }
  private get invoiceForeignRefunds() { return new ForeignInvoiceRefunds(this.prisma,this.seq,this.audit,this.accounting); }
  @Get("invoice-foreign-refunds")
  @Header("Cache-Control","private, no-store")
  @RequirePermission("account.view")
  invoiceForeignHistory(@Query() query:{page?:string},@Req() req:Request & {user:AuthUser}){return this.invoiceForeignRefunds.history(req.user,query);}
  @Get("invoice-foreign-refunds/:kind/:sourceId/preview")
  @Header("Cache-Control","private, no-store")
  @RequirePermission("account.reverse")
  invoiceForeignPreview(@Param("kind") kind:string,@Param("sourceId") id:string,@Req() req:Request & {user:AuthUser}){return this.invoiceForeignRefunds.preview(req.user,kind,id);}
  @Post("invoice-foreign-refunds/:kind/:sourceId")
  @RequirePermission("account.reverse")
  invoiceForeignPost(@Param("kind") kind:string,@Param("sourceId") id:string,@Body() body:unknown,@Headers("idempotency-key") key:string|undefined,@Req() req:Request & {user:AuthUser}){return this.invoiceForeignRefunds.post(req.user,kind,id,body,key);}
  @Get("invoice-foreign-refunds/submission/:kind/:sourceId/:key")
  @Header("Cache-Control","private, no-store")
  @RequirePermission("account.view")
  invoiceForeignRecover(@Param("kind") kind:string,@Param("sourceId") id:string,@Param("key") key:string,@Req() req:Request & {user:AuthUser}){return this.invoiceForeignRefunds.recover(req.user,kind,id,key);}
  @Get("invoice-foreign-refunds/:id")
  @Header("Cache-Control","private, no-store")
  @RequirePermission("account.view")
  invoiceForeignDetails(@Param("id") id:string,@Req() req:Request & {user:AuthUser}){return this.invoiceForeignRefunds.details(req.user,id);}
  private get supplierForeignSettlements() { return new SupplierForeignSettlements(this.prisma, this.seq, this.audit, this.accounting); }

  @Post("supplier-foreign-settlements")
  @RequirePermission("account.post")
  supplierForeignPost(@Body() body: unknown, @Req() req: Request & {user:AuthUser}, @Headers("idempotency-key") key?:string) { return this.supplierForeignSettlements.post(req.user,body,key); }

  @Get("supplier-foreign-settlements/candidates")
  @Header("Cache-Control","private, no-store")
  @RequirePermission("account.post")
  supplierForeignCandidates(@Query() query:{supplierId?:string;branchId?:string;currency?:string}, @Req() req:Request & {user:AuthUser}) { return this.supplierForeignSettlements.candidates(query,req.user); }

  @Get("supplier-foreign-settlements/submission/:key")
  @Header("Cache-Control","private, no-store")
  @RequirePermission("account.view")
  supplierForeignSubmission(@Param("key") key:string,@Req() req:Request & {user:AuthUser}) {return this.supplierForeignSettlements.submission(req.user,key);}

  @Get("supplier-foreign-settlements/:id")
  @Header("Cache-Control","private, no-store")
  @RequirePermission("account.view")
  supplierForeignDetails(@Param("id") id:string,@Req() req:Request & {user:AuthUser}) {return this.supplierForeignSettlements.details(req.user,id);}

  @Get("supplier-foreign-settlements")
  @Header("Cache-Control","private, no-store")
  @RequirePermission("account.view")
  supplierForeignHistory(@Query() query:{page?:string},@Req() req:Request & {user:AuthUser}) {return this.supplierForeignSettlements.history(req.user,query);}

  @Post("foreign-settlements")
  @RequirePermission("account.post")
  foreignSettlement(@Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) { return this.foreignSettlements.post(req.user, body, key); }

  @Get("foreign-settlements/candidates")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.post")
  foreignSettlementCandidates(@Query() query: { customerId?: string; branchId?: string; currency?: string }, @Req() req: Request & { user: AuthUser }) { return this.foreignSettlements.candidates(query, req.user); }

  @Get("foreign-settlements/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  foreignSettlementSubmission(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) { return this.foreignSettlements.submission(req.user, key); }

  @Get("foreign-settlements/:id")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  foreignSettlementDetails(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) { return this.foreignSettlements.details(req.user, id); }

  @Get("foreign-settlements")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  foreignSettlementHistory(@Query() query: { page?: string }, @Req() req: Request & { user: AuthUser }) { return this.foreignSettlements.history(req.user, query); }

  @Post("cash-vouchers")
  @RequirePermission("account.post")
  cashVoucher(@Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return postCashVoucher(this.prisma, this.accounting, this.audit, req.user, body, key);
  }

  @Post("bank-vouchers")
  @RequirePermission("account.post")
  bankVoucher(@Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return postBankVoucher(this.prisma, this.accounting, this.audit, req.user, body, key);
  }

  @Post("vouchers")
  @RequirePermission("account.post")
  voucher(@Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return postManualVoucher(this.prisma, this.accounting, this.audit, req.user, body, key);
  }

  @Get("vouchers/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.post")
  async voucherSubmission(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    const id = submissionId("manual-voucher", [req.user.id], key).replace(":", "_");
    const saved = await this.prisma.journalEntry.findUnique({ where: { id }, include: { lines: true } });
    if (!saved) throw new NotFoundException("Voucher is not confirmed. Retry the original submission.");
    return saved;
  }

  @Post("service-vouchers")
  @RequirePermission("account.create")
  serviceVoucher(@Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return postServiceVoucher(this.prisma, this.seq, this.accounting, this.audit, req.user, body, key);
  }

  @Post("visa-vouchers")
  @RequirePermission("account.create")
  visaVoucher(@Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return postServiceVoucher(this.prisma, this.seq, this.accounting, this.audit, req.user, body, key, "VISA");
  }

  @Get("visa-vouchers/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.create")
  async visaVoucherSubmission(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    const id = submissionId("visa-voucher", [req.user.id], key).replace(":", "_");
    const saved = await this.prisma.serviceInvoice.findUnique({ where: { id }, include: { lines: true } });
    if (!saved || saved.kind !== "VISA") throw new NotFoundException("Visa invoice is not confirmed. Retry the original submission.");
    return saved;
  }

  @Get("visa-vouchers")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  visaVoucherList(@Query() q: { page?: string }) { return this.invoiceList(q, "VISA"); }

  @Get("visa-vouchers/:id/quotations")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  async visaQuotationReview(@Param("id") id: string) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new BadRequestException("Select a valid visa invoice");
    const invoice = await this.prisma.serviceInvoice.findUnique({ where: { id }, include: { lines: { orderBy: { id: "asc" } } } });
    if (!invoice || invoice.kind !== "VISA") throw new NotFoundException("Visa invoice unavailable");
    const quotations = readVisaLineQuotations(invoice);
    return { invoiceNumber: invoice.invoiceNumber, lines: invoice.lines.filter(line => quotations.get(line.id)).map(line => {
      const details = line.visaDetails && typeof line.visaDetails === "object" && !Array.isArray(line.visaDetails) ? line.visaDetails : {};
      return { id: line.id, fullName: typeof details.fullName === "string" ? details.fullName : "", qty: line.qty, unitCost: line.unitCost, unitPrice: line.unitPrice, amount: line.amount, foreignPricing: quotations.get(line.id) };
    }) };
  }

  @Get("service-vouchers/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.create")
  async serviceVoucherSubmission(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    const id = submissionId("service-voucher", [req.user.id], key).replace(":", "_");
    const saved = await this.prisma.serviceInvoice.findUnique({ where: { id }, include: { lines: true } });
    if (!saved || saved.kind !== "GENERAL") throw new NotFoundException("Invoice is not confirmed. Retry the original submission.");
    return saved;
  }

  @Get("service-vouchers")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.view")
  async serviceVoucherList(@Query() q: { page?: string }) {
    return this.invoiceList(q, "GENERAL");
  }

  private async invoiceList(q: { page?: string }, kind: "GENERAL" | "VISA") {
    const page = Number(q.page || "1");
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new BadRequestException("Use a positive invoice page number");
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.serviceInvoice.count({ where: { kind } }),
      this.prisma.serviceInvoice.findMany({ where: { kind }, orderBy: [{ date: "desc" }, { id: "desc" }], skip: (page - 1) * 50, take: 50, select: { id: true, invoiceNumber: true, foreignPricing: true, date: true, status: true, net: true, cost: true, paid: true, customer: { select: { fullName: true } }, supplier: { select: { name: true } } } }),
    ]);
    return { rows, total, page, pageSize: 50 };
  }

  private receiptId(userId: string, key: unknown) { return receiptSubmissionId(userId, key); }
  private get receiptOperations() { return new ReceiptOperations(this.prisma, this.seq, this.audit, this.accounting); }

  @Post("receipt-batches")
  @RequirePermission("account.post")
  createReceiptBatch(@Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return this.receiptOperations.createBatch(body, req.user, key);
  }

  @Get("receipt-batches/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.post")
  receiptBatchSubmission(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    return this.receiptOperations.batchSubmission(req.user, key);
  }

  @Get("receipt-batches/candidates")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.post")
  receiptBatchCandidates(@Query() query: { customerId?: string; branchId?: string; q?: string }, @Req() req: Request & { user: AuthUser }) {
    return this.receiptOperations.batchCandidates(query, req.user);
  }

  @Get("receipt-batches")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.post")
  receiptBatchHistory(@Query() query: { page?: string; q?: string }, @Req() req: Request & { user: AuthUser }) {
    return this.receiptOperations.batchHistory(query, req.user);
  }

  @Get("receipt-batches/:id")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.post")
  receiptBatchDetails(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) {
    return receiptBatchDetails(this.prisma, req.user, id);
  }

  @Post("receipt-batches/:id/review")
  @RequirePermission("account.post")
  reviewReceiptBatch(@Param("id") id: string, @Body() body: { reviewed?: boolean }, @Req() req: Request & { user: AuthUser }) {
    return this.receiptOperations.reviewBatch(id, body.reviewed === true, req.user);
  }

  @Get("receipts/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.post")
  async receiptSubmission(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    const receipt = await this.prisma.receipt.findUnique({ where: { id: this.receiptId(req.user.id, key) } });
    if (!receipt) throw new NotFoundException("Receipt is not confirmed. Retry the original submission.");
    return { id: receipt.id, receiptNo: receipt.receiptNo, amount: receipt.amount, method: receipt.method, bookingId: receipt.bookingId, ticketSaleId: receipt.ticketSaleId, hotelBookingId: receipt.hotelBookingId, transportBookingId: receipt.transportBookingId, starBookingId: receipt.starBookingId, serviceInvoiceId: receipt.serviceInvoiceId };
  }

  @Get("receipt-sources/:source/:id")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("account.post")
  receiptSource(@Param("source") source: string, @Param("id") id: string, @Req() req: Request & { user: AuthUser }) {
    return this.receiptOperations.sourceSummary(req.user, source, id);
  }

  @Post("receipts/:id/review")
  @RequirePermission("account.post")
  async reviewReceipt(@Param("id") id: string, @Body() body: { reviewed?: boolean }, @Req() req: Request & { user: AuthUser }) {
    return this.receiptOperations.review(id, body.reviewed === true, req.user);
  }

  @Post("journals")
  @RequirePermission("account.post")
  async createJournal(
    @Body() body: {
      date?: string;
      memo?: string;
      kind?: string;
      lines: { accountId: string; debit: number; credit: number; memo?: string; partyType?: string; partyId?: string }[];
    },
    @Req() req: Request & { user: AuthUser },
  ) {
    return this.accounting.postJournal({
      date: body.date ? new Date(body.date) : new Date(),
      memo: body.memo || "Manual posting",
      kind: body.kind || "MANUAL",
      module: "accounts",
      branchId: req.user.defaultBranchId,
      userId: req.user.id,
      lines: body.lines || [],
    });
  }

  @Post("journals/:id/post")
  @RequirePermission("account.post")
  async postExisting(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) {
    return this.accounting.postExisting(id, req.user.id);
  }

  @Post("journals/:id/reverse")
  @RequirePermission("account.reverse")
  async reverse(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) {
    return this.accounting.reverse(id, req.user.id);
  }

  @Post("receipts")
  @RequirePermission("account.post")
  async createReceipt(
    @Body() body: ReceiptInput,
    @Req() req: Request & { user: AuthUser },
    @Headers("idempotency-key") requestKey?: string,
  ) {
    return this.receiptOperations.create(body, req.user, requestKey);
  }

  private get paymentOperations() { return new PaymentOperations(this.prisma, this.seq, this.audit, this.accounting); }

  @Get("payments/pending")
  @RequirePermission("account.post")
  pendingPayments(@Req() req: Request & { user: AuthUser }) { return this.paymentOperations.pending(req.user); }

  @Get("payments/submission/:key")
  @RequirePermission("account.post")
  async paymentSubmission(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    const saved = await this.prisma.payment.findUnique({ where: { id: paymentSubmissionId(req.user.id, key) } });
    if (!saved) throw new NotFoundException("Payment is unconfirmed. Retry original details.");
    return saved;
  }

  @Post("payments/:id/review")
  @RequirePermission("account.post")
  reviewPayment(@Param("id") id: string, @Body() body: { reviewed?: boolean }, @Req() req: Request & { user: AuthUser }) { return this.paymentOperations.review(id, body.reviewed === true, req.user); }

  @Post("payments")
  @RequirePermission("account.post")
  createPayment(@Body() body: PaymentInput, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) { return this.paymentOperations.create(body, req.user, key); }

  @Post("expenses")
  @RequirePermission("account.post")
  async createExpense(
    @Body() body: { category: string; amount: MoneyInput; supplierId?: string; branchId?: string; notes?: string },
    @Req() req: Request & { user: AuthUser },
  ) {
    return this.prisma.$transaction(async tx => {
    const journal = await this.accounting.postExpense({
      db: tx,
      userId: req.user.id,
      amount: money(body.amount, true),
      category: body.category,
      branchId: body.branchId || req.user.defaultBranchId,
    });
    const expenseNo = await this.seq.next("exp", "ZAT-EXP", tx);
    return tx.expense.create({
      data: {
        expenseNo,
        category: body.category,
        amount: money(body.amount, true),
        supplierId: body.supplierId,
        branchId: body.branchId || req.user.defaultBranchId,
        notes: body.notes,
        journalId: journal.id,
      },
    });
    });
  }

  @Get("general-ledger")
  @RequirePermission("account.view")
  async gl(@Query() q: { accountId?: string; from?: string; to?: string }) {
    return this.prisma.journalLine.findMany({
      where: {
        accountId: q.accountId,
        journal: {
          status: { in: ["POSTED", "REVERSED"] },
          date: {
            gte: q.from ? new Date(q.from) : undefined,
            lte: q.to ? new Date(q.to) : undefined,
          },
        },
      },
      include: { journal: true, account: true },
      orderBy: { journal: { date: "asc" } },
    });
  }

  @Get("trial-balance")
  @RequirePermission("report.view")
  async trial(@Query() q: { asOf?: string }) {
    const data = await this.accounting.trialBalance(q.asOf ? new Date(q.asOf) : undefined);
    return data.rows;
  }

  @Get("profit-loss")
  @RequirePermission("report.view")
  async pl(@Query() q: { from?: string; to?: string }) {
    const from = q.from ? new Date(q.from) : new Date(new Date().getFullYear(), 0, 1);
    const to = q.to ? new Date(q.to) : new Date();
    return this.accounting.profitLoss(from, to);
  }

  @Get("balance-sheet")
  @RequirePermission("report.view")
  async bs(@Query() q: { asOf?: string }) {
    const tb = await this.trial(q);
    const by = (t: string) => tb.filter((r) => r.type === t);
    const sum = (t: string) =>
      by(t).reduce((sum, row) => sum.plus(t === "ASSET" ? row.balance : new Prisma.Decimal(row.balance).negated()), new Prisma.Decimal(0)).toFixed(2);
    return {
      assets: by("ASSET"),
      liabilities: by("LIABILITY"),
      equity: by("EQUITY"),
      totals: { assets: sum("ASSET"), liabilities: sum("LIABILITY"), equity: sum("EQUITY") },
    };
  }

  @Get("cash-flow")
  @RequirePermission("report.view")
  async cashFlow(@Query() q: { from?: string; to?: string }) {
    const today = new Date().toISOString().slice(0,10);
    const day = (value: string) => { if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).getUTCFullYear() < 1 || new Date(value).toISOString().slice(0,10) !== value) throw new BadRequestException("Select valid UTC cash-flow dates"); return new Date(value + "T00:00:00.000Z"); };
    const from = day(q.from ?? today.slice(0,4) + "-01-01"), until = day(q.to ?? today); until.setUTCDate(until.getUTCDate() + 1);
    if (from >= until) throw new BadRequestException("Select a valid cash-flow date range");
    const date = { gte: from, lt: until };
    const [receipts, foreign, partial, payments, expenses, customerRefunds, supplierReturns] = await this.prisma.$transaction([
      this.prisma.receipt.aggregate({ _sum: { amount: true }, where: { date } }),
      this.prisma.foreignSettlementAllocation.aggregate({ _sum: { bookedPKR: true, receivedPKR: true }, where: { receipt: { date } } }),
      this.prisma.foreignPartialReceipt.aggregate({ _sum: { bookedPKR: true, receivedPKR: true }, where: { receipt: { date } } }),
      this.prisma.payment.aggregate({ _sum: { amount: true }, where: { date } }),
      this.prisma.expense.aggregate({ _sum: { amount: true }, where: { date } }),
      // Customer payouts are journal-backed; a credit note without a cash leg is not an outflow.
      // Existing payment/expense representations own their recorded dates and must not be counted twice.
      this.prisma.$queryRaw<{ amount: string }[]>`
        SELECT COALESCE(SUM(l.credit),0)::text AS amount
        FROM "JournalLine" l JOIN "JournalEntry" j ON j.id=l."journalId"
        JOIN "ChartOfAccount" a ON a.id=l."accountId"
        WHERE a.code IN ('1100','1200') AND l.credit>0 AND j.kind='CUSTOMER_REFUND'
          AND j.status IN ('POSTED','REVERSED') AND j.date>=${from} AND j.date<${until}
          AND NOT EXISTS (SELECT 1 FROM "Payment" p WHERE p."journalId"=j.id)
          AND NOT EXISTS (SELECT 1 FROM "Expense" e WHERE e."journalId"=j.id)
      `,
      this.prisma.$queryRaw<{ amount: string }[]>`
        SELECT COALESCE(SUM(l.debit),0)::text AS amount
        FROM "JournalLine" l JOIN "JournalEntry" j ON j.id=l."journalId"
        JOIN "ChartOfAccount" a ON a.id=l."accountId"
        WHERE a.code IN ('1100','1200') AND l.debit>0 AND j.kind='SUPPLIER_REFUND'
          AND j.module='supplier-credit-receipt' AND j.status='POSTED' AND j.date>=${from} AND j.date<${until}
      `,
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const inflows = new Prisma.Decimal(receipts._sum.amount ?? 0).minus(foreign._sum.bookedPKR ?? 0).plus(foreign._sum.receivedPKR ?? 0).minus(partial._sum.bookedPKR ?? 0).plus(partial._sum.receivedPKR ?? 0).plus(supplierReturns[0]?.amount ?? 0);
    const outflows = new Prisma.Decimal(payments._sum.amount ?? 0).plus(expenses._sum.amount ?? 0).plus(customerRefunds[0]?.amount ?? 0);
    return { inflows: inflows.toFixed(2), outflows: outflows.toFixed(2), net: inflows.minus(outflows).toFixed(2) };
  }

  @Get("ageing")
  @RequirePermission("report.view")
  async ageing() {
    const bookings = await this.prisma.umrahBooking.findMany({
      where: { balance: { gt: 0 } },
      include: { customer: true },
    });
    const now = Date.now();
    return bookings.map((b) => {
      const days = Math.floor((now - b.createdAt.getTime()) / 86400000);
      const bucket = days <= 30 ? "0-30" : days <= 60 ? "31-60" : days <= 90 ? "61-90" : "90+";
      return { bookingNumber: b.bookingNumber, customer: b.customer.fullName, balance: b.balance.toFixed(2), days, bucket };
    });
  }

  @Get("customer-ledger/:customerId")
  @RequirePermission("account.view")
  async customerLedger(@Param("customerId") customerId: string) {
    const lines = await this.accounting.partyLedger("customer", customerId);
    return { lines };
  }

  @Get("supplier-ledger/:supplierId")
  @RequirePermission("account.view")
  async supplierLedger(@Param("supplierId") supplierId: string) {
    const lines = await this.accounting.partyLedger("supplier", supplierId);
    return { lines };
  }

  @Get("receivables")
  @RequirePermission("account.view")
  async receivables() {
    return this.accounting.arAp("customer");
  }

  @Get("payables")
  @RequirePermission("account.view")
  async payables() {
    return this.accounting.arAp("supplier");
  }

  @Get("day-book")
  @RequirePermission("account.view")
  async dayBook(@Query() q: { from?: string; to?: string }) {
    return this.prisma.journalEntry.findMany({
      where: {
        status: { in: ["POSTED", "REVERSED"] },
        date: {
          gte: q.from ? new Date(q.from) : undefined,
          lte: q.to ? new Date(q.to) : undefined,
        },
      },
      include: { lines: { include: { account: true } } },
      orderBy: { date: "asc" },
    });
  }

  @Get("openings")
  @RequirePermission("account.view")
  async openings() {
    return this.prisma.journalEntry.findMany({
      where: { kind: "OPENING" },
      include: { lines: { include: { account: true } } },
      orderBy: { date: "desc" },
    });
  }

  @Post("openings")
  @RequirePermission("account.post")
  async createOpening(
    @Body() body: { accountId: string; debit?: number; credit?: number; date?: string; memo?: string },
    @Req() req: Request & { user: AuthUser },
  ) {
    return this.accounting.postOpening({
      userId: req.user.id,
      accountId: body.accountId,
      debit: money(body.debit ?? 0),
      credit: money(body.credit ?? 0),
      date: body.date ? new Date(body.date) : new Date(),
      memo: body.memo,
      branchId: req.user.defaultBranchId,
    });
  }

  @Post("adjustments")
  @RequirePermission("account.post")
  async adjust(
    @Body() body: { memo: string; lines: { accountId: string; debit: number; credit: number }[] },
    @Req() req: Request & { user: AuthUser },
  ) {
    return this.accounting.postAdjustment({
      userId: req.user.id,
      memo: body.memo,
      lines: body.lines,
      branchId: req.user.defaultBranchId,
    });
  }

  @Get("invoices")
  @RequirePermission("account.view")
  async invoices() {
    return this.prisma.serviceInvoice.findMany({ include: { customer: true, lines: true }, orderBy: { createdAt: "desc" }, take: 200 });
  }

  @Post("invoices")
  @RequirePermission("account.create")
  async createInvoice(
    @Body() body: {
      customerId?: string;
      notes?: string;
      tax?: MoneyInput;
      discount?: MoneyInput;
      lines: { serviceId?: string; description: string; qty?: number; unitPrice: MoneyInput; cost?: MoneyInput }[];
    },
    @Req() req: Request & { user: AuthUser },
  ) {
    return this.prisma.$transaction(async tx => {
    const lines = invoiceLines(body?.lines);
    const sellingPrice = sumMoney(lines.map(l => l.amount));
    const cost = sumMoney(lines.map(l => l.cost));
    const tax = money(body.tax ?? 0), discount = money(body.discount ?? 0);
    const net = money(sellingPrice.minus(discount).plus(tax));
    const invoiceNumber = await this.seq.next("inv", "INV", tx);
    const rec = await tx.serviceInvoice.create({
      data: {
        invoiceNumber,
        customerId: body.customerId,
        branchId: req.user.defaultBranchId,
        status: "POSTED",
        cost,
        sellingPrice,
        tax,
        discount,
        net,
        notes: body.notes,
        lines: {
          create: lines.map((l) => ({
            serviceId: l.serviceId,
            description: l.description,
            qty: l.qty,
            unitPrice: l.unitPrice,
            amount: l.amount,
          })),
        },
      },
      include: { lines: true },
    });
    const sale = await this.accounting.postSale({
      db: tx,
      userId: req.user.id,
      module: "service",
      sourceId: rec.id,
      amount: net,
      customerId: rec.customerId,
      branchId: rec.branchId,
      memo: `Service invoice ${rec.invoiceNumber}`,
    });
    if (cost.greaterThan(0)) {
      await this.accounting.postCost({
        db: tx,
        userId: req.user.id,
        module: "service",
        sourceId: rec.id,
        amount: cost,
        branchId: rec.branchId,
        memo: `Service cost ${rec.invoiceNumber}`,
      });
    }
    return tx.serviceInvoice.update({
      where: { id: rec.id },
      data: { journalId: sale?.id },
      include: { lines: true, customer: true },
    });
    });
  }

  @Get("agent-ledger/:agentId")
  @RequirePermission("agent.view")
  async agentLedger(@Param("agentId") agentId: string) {
    const [bookings, commissions, tickets] = await Promise.all([
      this.prisma.umrahBooking.findMany({ where: { agentId } }),
      this.prisma.agentCommission.findMany({ where: { agentId } }),
      this.prisma.ticketSale.findMany({ where: { agentId } }),
    ]);
    return { bookings, commissions, tickets };
  }
}
