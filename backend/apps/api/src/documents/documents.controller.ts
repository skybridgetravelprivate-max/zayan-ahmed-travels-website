import {authorizeInternalFile,assertInternalFileUnused} from "../management/internal-field-files";
import {internalFileMimes} from "../../../../packages/config/internal-forms.cjs";
import {protectedDocumentTitles,protectedDocumentFamilies,type ProtectedDocumentFamily} from "../../../../packages/config/document-layout.cjs";
import {WebsiteCmsService} from "../website/website-cms.service";
import {parseContent} from "../../../../packages/config/website-content.cjs";
import { readInvoiceForeignRefund } from "../workflows/foreign-invoice-refunds";
import { financialAuthority, readFinancialAction } from "../finance/financial-action-proof";
import { SupplierForeignPartials } from "../finance/supplier-foreign-partials";
import { SequenceService } from "../common/sequence.service";
import { AccountingService } from "../finance/accounting.service";
import { readForeignPricing } from "../../../../packages/config/foreign-pricing.cjs";
import { storedFlightLegs, type FlightLeg } from "../workflows/flight-legs";
import { storedPackageVoucher } from "../umrah/stored-package-voucher";
import { assertHotelInvoiceQuotation } from "../reservation/hotel-invoice-quotation";
import { foreignReceiptProjection } from "../finance/foreign-settlement-proof";
import { packageBillingReference } from "../umrah/package-component-links";
import { readVisaLineQuotations } from "../finance/visa-line-quotations";
import { readTransportQuotation } from "../workflows/transport-quotation";
import { customerTicketPricing, readTicketPricing } from "../../../../packages/config/ticket-pricing.cjs";
import { receiptBatchDetails } from "../finance/receipt-operations";
import { ticketSeatBookingDetails } from "../workflows/ticket-seat-bookings";
import { groupFlightSnapshot } from "../workflows/ticket-group-itinerary";
import { transportInvoiceDetails } from "../workflows/transport-invoices";
import type { TransportCancellation } from "../workflows/transport-cancellation-proof";
import { websiteImage } from "../website/website-image";
import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Request, Response } from "express";
import { PrismaService } from "../common/prisma.service";
import { Prisma } from "@prisma/client";
import { MAX_UPLOAD_BYTES, StorageService } from "../common/storage.service";
import { safeDownloadName } from "../common/storage-path";
import { AuditService } from "../common/audit.service";
import { JwtAuthGuard } from "../auth/jwt.guard";
import { PermissionGuard, RequirePermission } from "../auth/permission.guard";
import { AuthUser } from "../auth/auth.types";
import { requirePermission, ticketInvoiceWhere } from "../auth/record-scope";
import {
  authorizeDocumentOwner,
  authorizeStoredDocument,
} from "./document-scope";
import { DocumentPdfService,drawQuotation,drawProtectedBody } from "./document-pdf.service";

@Controller("v1/documents")
@UseGuards(JwtAuthGuard, PermissionGuard)
export class DocumentsController {
  private readonly logger = new Logger(DocumentsController.name);

  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
    private audit: AuditService,
  ) {}

  @Get("layout-preview")
  @RequirePermission("settings.manage")
  async layoutPreview(@Req() req:Request&{user:AuthUser},@Res() res:Response,@Query("template") template:string|undefined,@Query("mode") mode:string|undefined){
    if((template!==undefined&&!["quotation",...Object.keys(protectedDocumentFamilies)].includes(template))||(mode!==undefined&&!["INCLUDED","EXCLUDED"].includes(mode)))throw new BadRequestException("Invalid document preview mode");
    const row=await new WebsiteCmsService(this.prisma,this.audit).read(req.user,"document-layout");
    const layout=parseContent(row.draft).documentLayout;
    if(!layout)throw new NotFoundException();
    const pdf=new DocumentPdfService(this.prisma);
    return pdf.pipeA4(res,"sample-document-layout",pdf.parseMode(mode),(doc,brand)=>{
      doc.font("Helvetica-Bold").fontSize(13).text("SAMPLE - NOT VALID FOR TRAVEL OR PAYMENT");
      doc.font("Helvetica").fontSize(10);
      if(template==="quotation"){drawQuotation(doc,pdf,{number:"SYNTHETIC-QUOTE",date:"2035-01-02",currency:"PKR",customer:"SYNTHETIC CUSTOMER",items:[{description:"SYNTHETIC ITEM A",quantity:"2",selling:"50.00"},{description:"SYNTHETIC ITEM B",quantity:"1",selling:"23.45"}],totals:[{label:"Subtotal",value:"123.45"},{label:"Discount",value:"0.00"},{label:"Tax",value:"0.00"},{label:"Net",value:"123.45"}],terms:"SYNTHETIC QUOTATION TERMS"},pdf.parseMode(mode),{...brand,terms:"SYNTHETIC COMPANY TERMS"},layout);return;}
      if(template&&Object.hasOwn(protectedDocumentFamilies,template)){doc.fontSize(16).text(protectedDocumentTitles[template as ProtectedDocumentFamily]+" SYNTHETIC-SAMPLE");drawProtectedBody(doc,layout,template as ProtectedDocumentFamily,{details:()=>pdf.writeKV(doc,[["Document no.","SYNTHETIC-SAMPLE"],["Date","2035-01-02"],["Customer","SYNTHETIC CUSTOMER"],["Currency","PKR"]]),items:()=>doc.text("SYNTHETIC SERVICE x2"+(mode==="EXCLUDED"?"":" @ 50.00 = 100.00")),totals:()=>{pdf.customerLines(pdf.parseMode(mode),[{label:template==="receipt"?"Amount":"Net",value:"100.00"}]).forEach(line=>doc.text(line.label+": "+line.value));}},{...brand,terms:"SYNTHETIC COMPANY TERMS"});return;}
      pdf.writeKV(doc,[["Document","Layout preview only"],["Reference","SYNTHETIC-SAMPLE"],["Amount","0.00 - example only"]]);
      doc.text("No customer, booking or financial record is read or created by this preview.");
    },{layoutOverride:layout,includeCompanyTerms:false,internalReport:template==="supplierForeignPartial",template:template as "quotation"|ProtectedDocumentFamily|undefined});
  }

  @Post("upload")
  @RequirePermission("document.create")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
    }),
  )
  async upload(
    @UploadedFile() file: Express.Multer.File,
    @Query() q: { entityType?: string; entityId?: string },
    @Req() req: Request & { user: AuthUser },
  ) {
    if (!file?.buffer) throw new BadRequestException("A file is required.");
    if (!q.entityType || !q.entityId)
      throw new NotFoundException("Document owner required");
    if(q.entityType==="internalField"){await authorizeInternalFile(this.prisma,req.user,q.entityId,true);if(!internalFileMimes.includes(file.mimetype))throw new BadRequestException("Internal attachments accept PDF, JPEG or PNG only");}
    await authorizeDocumentOwner(
      this.prisma,
      req.user,
      q.entityType,
      q.entityId,
    );
    if (q.entityType === "cmsPage") {
      await this.storage.assertUploadsEnabled();
      file = await websiteImage(file);
    }
    const stored = await this.storage.put(
      file.buffer,
      file.originalname,
      file.mimetype,
    );
    try {
      const create=(db:Pick<PrismaService,"storedDocument">)=>db.storedDocument.create({
        data: {
          fileName: stored.fileName,
          mimeType: stored.mimeType,
          sizeBytes: stored.size,
          storageKey: stored.key,
          entityType: q.entityType,
          entityId: q.entityId,
          uploadedById: req.user.id,
        },
        select: {
          id: true,
          fileName: true,
          mimeType: true,
          sizeBytes: true,
          entityType: true,
          entityId: true,
          status: true,
          uploadedById: true,
          createdAt: true,
        },
      });
      const document=q.entityType==="internalField"?await this.prisma.$transaction(async tx=>{await tx.$executeRaw`SELECT pg_advisory_xact_lock(820281)`;await authorizeInternalFile(tx,req.user,q.entityId!,true);return create(tx);}):await create(this.prisma);
      return document;
    } catch (metadataError) {
      let persistedDocument;
      try {
        persistedDocument = await this.prisma.storedDocument.findFirst({
          where: { storageKey: stored.key },
          select: {
            id: true,
            fileName: true,
            mimeType: true,
            sizeBytes: true,
            entityType: true,
            entityId: true,
            status: true,
            uploadedById: true,
            createdAt: true,
          },
        });
      } catch (verificationError) {
        const reason =
          verificationError instanceof Error
            ? verificationError.name
            : "UnknownError";
        this.logger.error(
          `Document metadata outcome is uncertain for storage key ${stored.key} (${reason}).`,
        );
        throw new ServiceUnavailableException(
          "Document metadata outcome is uncertain; storage reconciliation requires operator attention.",
        );
      }
      if (persistedDocument) return persistedDocument;
      try {
        await this.storage.delete(stored.key);
      } catch (cleanupError) {
        this.storage.logCleanupFailure(stored.key, cleanupError);
        throw new ServiceUnavailableException(
          "Document metadata was not saved; storage cleanup requires operator attention.",
        );
      }
      throw metadataError;
    }
  }

  @Get(":id/download")
  @RequirePermission("document.view")
  async download(
    @Param("id") id: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    const doc = await this.prisma.storedDocument.findUnique({ where: { id } });
    if (!doc) return res.status(404).send("Not found");
    await authorizeStoredDocument(this.prisma, req.user, doc);
    if(doc.entityType==="internalField"&&!["UPLOADED","VERIFIED"].includes(doc.status))throw new NotFoundException();
    const buf = await this.storage.get(doc.storageKey);
    res.setHeader("Content-Type", doc.mimeType);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${safeDownloadName(doc.fileName)}"`,
    );
    res.send(buf);
  }

  @Delete(":id")
  @RequirePermission("document.delete")
  async delete(
    @Param("id") id: string,
    @Req() req: Request & { user: AuthUser },
  ) {
    const document = await this.prisma.storedDocument.findUnique({
      where: { id },
    });
    if (!document) throw new NotFoundException("Document not found");
    await authorizeStoredDocument(this.prisma, req.user, document);
    await this.prisma.$transaction(async (tx) => {
      if(document.entityType==="internalField"){await tx.$executeRaw`SELECT pg_advisory_xact_lock(820281)`;await authorizeInternalFile(tx,req.user,document.entityId!,true);await assertInternalFileUnused(tx,document.entityId!,id);}
      if (document.entityType === "cmsPage") {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(820281)`;
        if (await tx.cmsMedia.findFirst({ where: { documentId: id } }))
          throw new BadRequestException(
            "Remove unreferenced website media through the Website library first",
          );
      }
      await tx.storedDocument.delete({ where: { id } });
      await this.audit.log({
        userId: req.user.id,
        action: "document.delete",
        entity: "StoredDocument",
        entityId: id,
        before: { mimeType: document.mimeType, sizeBytes: document.sizeBytes },
        after: { storageCleanup: "pending" },
        ipAddress: req.ip,
        db: tx,
      });
    });
    try {
      await this.storage.delete(document.storageKey);
    } catch (cleanupError) {
      this.storage.logCleanupFailure(document.storageKey, cleanupError);
      throw new ServiceUnavailableException(
        "Document record was removed; storage object cleanup requires operator attention.",
      );
    }
    try {
      await this.audit.log({
        userId: req.user.id,
        action: "document.storage_cleanup",
        entity: "StoredDocument",
        entityId: id,
        after: { status: "complete" },
        ipAddress: req.ip,
      });
    } catch (auditError) {
      const reason =
        auditError instanceof Error ? auditError.name : "UnknownError";
      this.logger.error(
        `Document deletion audit confirmation is pending for ${id} (${reason}).`,
      );
      throw new ServiceUnavailableException(
        "Document and storage object were removed; audit confirmation requires operator attention.",
      );
    }
    return { ok: true };
  }
}

@Controller("v1/pdf")
@UseGuards(JwtAuthGuard, PermissionGuard)
@RequirePermission("document.view")
export class PdfController {
  constructor(
    private prisma: PrismaService,
    private pdf: DocumentPdfService,
  ) {}

  @Get("financial-action/:id")
  async financialAction(@Param("id") id: string, @Query("mode") mode: string, @Res() res: Response, @Req() req: Request & { user: AuthUser }) {
    financialAuthority(req.user);
    if (!/^fac_[a-f0-9]{64}$/.test(id)) throw new BadRequestException("Invalid financial document reference");
    const saved = await this.prisma.$transaction(tx => readFinancialAction(tx, id), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const data = saved.data, m = this.pdf.parseMode(mode), supplier = data.action === "SUPPLIER_CREDIT_RECEIPT";
    return this.pdf.pipeA4(res, `${supplier ? "Supplier-return" : "Cancellation"}-${data.reference}`, m, (doc,brand,layout) => {
      doc.fontSize(16).text(supplier ? "Supplier money returned" : "Invoice cancellation confirmation - CANCELLED");
      drawProtectedBody(doc,layout,"financialAction",{details:()=>{this.pdf.writeKV(doc, [["Reference", data.reference], ["Accounting date (UTC)", data.date.slice(0,10)], ["Method", data.method]]);
      doc.text(supplier ? "Records money already received. This document does not initiate a transfer." : "The complete invoice is cancelled. Original receipt history is retained. This is not an active travel voucher.");
      },totals:()=>{const amounts = [{ label: supplier ? "Actual received PKR" : "Actual customer refund PKR", value: data.amountPKR }];
      if (!supplier) amounts.push({ label: "Uncollected balance waived PKR", value: String(data.evidence.waivedPKR) });
      this.pdf.customerLines(m, amounts).forEach(line => doc.text(`${line.label}: ${line.value}`));
      }},brand);
    }, {template:"financialAction"});
  }

  @Get("supplier-foreign-partial/:id")
  async supplierForeignPartial(@Param("id") id: string, @Res() res: Response, @Req() req: Request & { user: AuthUser }) {
    if (!req.user.isSuperAdmin) throw new NotFoundException();
    const seq = new SequenceService(this.prisma), audit = new AuditService(this.prisma);
    const service = new SupplierForeignPartials(this.prisma, seq, audit, new AccountingService(this.prisma, seq, audit));
    // Validate all saved source/payment/journal evidence before PDF headers or bytes.
    const value = await service.details(req.user, id);
    return this.pdf.pipeA4(res, "Supplier-" + value.settlementNumber, "INCLUDED", (doc,brand,layout) => {
      doc.fontSize(16).text("Partial supplier payment " + value.settlementNumber);
      drawProtectedBody(doc,layout,"supplierForeignPartial",{details:()=>{this.pdf.writeKV(doc, [
        ["Supplier", value.supplier], ["Original invoice", value.reference],
        ["Accounting date (UTC)", value.date.slice(0, 10)], ["Payment reference", value.paymentNo], ["Method", value.method],
      ]);},totals:()=>{this.pdf.writeKV(doc,[
        ["Native amount paid", value.currency + " " + value.nativeAmount], ["Agreed PKR per native unit", value.calculation.cashQuotation.roe],
        ["Actual payment (PKR)", value.paidPKR], ["Original booked value cleared (PKR)", value.bookedPKR],
        ["Exchange gain (PKR)", value.gainPKR], ["Exchange loss (PKR)", value.lossPKR],
        ["Remaining native after this payment", value.currency + " " + value.remainingNativeAmount],
        ["Remaining booked PKR after this payment", value.remainingBookedPKR],
      ]);
      }});
      doc.moveDown().fontSize(9).text("Recorded accounting payment. This document does not initiate or verify a bank transfer.");
    }, { template:"supplierForeignPartial", internalReport: true, includeCompanyTerms: false });
  }

  private writeFlightItinerary(doc: PDFKit.PDFDocument, flights: FlightLeg[]) {
    for (const [index, leg] of flights.entries()) this.pdf.writeKV(doc, [
      [`Flight ${index + 1}`, `${leg.flightNumber} | ${leg.from} -> ${leg.to}`],
      ["Departure (UTC)", leg.departureAt.replace("T", " ").replace(".000Z", " UTC")],
      ["Arrival (UTC)", leg.arrivalAt.replace("T", " ").replace(".000Z", " UTC")],
    ]);
  }

  @Get("invoice-foreign-refund/:id")
  async invoiceForeignRefund(@Param("id") id:string,@Query("mode") mode:string,@Res() res:Response,@Req() req:Request & {user:AuthUser}) {
    if(!req.user.isSuperAdmin) throw new NotFoundException();
    const value=await this.prisma.$transaction(tx=>readInvoiceForeignRefund(tx,id),{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead}),m=this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res,"Refund-"+value.reference,m,(doc,brand,layout) => {
      doc.fontSize(16).text("Refund confirmation "+value.reference);
      drawProtectedBody(doc,layout,"invoiceForeignRefund",{details:()=>{this.pdf.writeKV(doc,[["Accounting date (UTC)",value.date.slice(0,10)],["Status","REFUNDED"]]);
      },items:()=>{if(m==="INCLUDED") {this.pdf.writeKV(doc,[["Recorded refund (PKR)",value.paidPKR],["Method",value.method]]);for(const [i,l] of value.lines.entries())this.pdf.writeKV(doc,[["Line",String(i+1)],["Native refund",l.currency+" "+l.nativeRefund],["Retained customer fee",l.currency+" "+l.customerFeeNative],["Agreed refund ROE",l.refundROE],["Recorded refund (PKR)",l.paidPKR]]);}
      }},brand);
    }, {template:"invoiceForeignRefund"});
  }

  private writeTransportSettlement(doc: PDFKit.PDFDocument, cancellation: TransportCancellation | null, bookingId: string, mode: "INCLUDED" | "EXCLUDED") {
    if (cancellation?.accountingDate) this.pdf.writeKV(doc, [["Accounting offset (UTC)", cancellation.accountingDate]]);
    if (mode !== "INCLUDED") return;
    const line = cancellation?.settlement?.lines.find(row => row.bookingId === bookingId);
    if (line?.foreign) {
      this.pdf.writeKV(doc, [["Original received (PKR)", line.originalPaid], ["Retained customer cancellation fee", `${line.foreign.currency} ${line.foreign.customerFeeNative}`], ["Recorded native refund", `${line.foreign.currency} ${line.foreign.nativeRefund}`], ["Agreed refund ROE (PKR per unit)", line.foreign.roe], ["Recorded customer refund (PKR)", line.refundAmount], ["Recorded refund method", cancellation!.settlement!.method]]);
      return;
    }
    if (line) this.pdf.writeKV(doc, [["Original received (PKR)",line.originalPaid],["Retained customer cancellation fee (PKR)",line.customerFee],["Recorded customer refund (PKR)",line.refundAmount],["Recorded refund method",cancellation!.settlement!.method]]);
  }

  @Get("quotation/:id")
  async quotation(
    @Param("id") id: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    await authorizeDocumentOwner(this.prisma, req.user, "quotation", id);
    const q = await this.prisma.quotation.findUnique({
      where: { id },
      include: { items: true, customer: true },
    });
    if (!q) return res.status(404).send("Not found");
    const m = this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res,q.quotationNumber,m,(doc,brand,layout)=>drawQuotation(doc,this.pdf,{
      number:q.quotationNumber,date:q.issuedAt?.toDateString?.()||"",currency:q.currency,customer:q.customer?.fullName??"-",
      items:q.items.map(item=>({description:item.description,quantity:String(item.quantity),selling:item.sellingPrice.toFixed(2)})),
      totals:[{label:"Subtotal",value:q.sellingTotal.toFixed(2)},{label:"Discount",value:q.discount.toFixed(2)},{label:"Tax",value:q.tax.toFixed(2)},{label:"Net",value:q.net.toFixed(2)}],terms:q.terms,
    },m,brand,layout),{template:"quotation"});
  }

  @Get("umrah-booking/:id")
  async umrahBooking(
    @Param("id") id: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    await authorizeDocumentOwner(this.prisma, req.user, "umrahBooking", id);
    const b = await this.prisma.umrahBooking.findUnique({
      where: { id },
      include: { customer: true, passengers: { include: { passenger: true } } },
    });
    if (!b) return res.status(404).send("Not found");
    const packageVoucher = storedPackageVoucher(b.packageComponents);
    if (packageVoucher && !packageVoucher.net.equals(b.net)) throw new BadRequestException("Package totals need review");
    const m = this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res, b.bookingNumber, m, (doc,brand,layout) => {
      doc.fontSize(16).text(`${packageVoucher ? "Package Voucher" : "Umrah Booking"} ${b.bookingNumber}${b.status === "CANCELLED" ? " - CANCELLED" : ""}`);
      if (packageVoucher) doc.fontSize(10).text("Financial voucher only. Supplier reservations and travel documents require separate confirmation.");
      drawProtectedBody(doc,layout,"umrahBooking",{details:()=>{this.pdf.writeKV(doc, [
        ["Document no.", b.bookingNumber],
        [packageVoucher ? "Voucher date (UTC)" : "Date", packageVoucher?.date || b.createdAt.toDateString()],
        ...(packageVoucher ? [["Currency", "PKR"] as [string, string]] : []),
        ["Customer", b.customer.fullName],
        ["Departure", b.departureDate?.toDateString() || "-"],
        ["Return", b.returnDate?.toDateString() || "-"],
      ]);
      },items:()=>{(b.passengers || []).forEach((p) =>
        doc.text(`PAX: ${p.passenger?.fullName || p.passengerId}`),
      );
      for (const [index, row] of (packageVoucher?.components || []).entries()) {
        this.pdf.writeKV(doc, [[`Component ${index + 1}`, row.kind], ["Description", row.description], ["Quantity", String(row.qty)]]);
        this.writeFlightItinerary(doc, row.flights);
        this.pdf.customerLines(m, [{ label: "Unit selling", value: row.selling }, { label: "Component total", value: row.net }]).forEach(line => doc.text(`${line.label}: ${line.value}`));
        if (m === "INCLUDED" && row.sellingQuotation) doc.text(`Unit quotation ${row.sellingQuotation.currency} ${row.sellingQuotation.amount} x ROE ${row.sellingQuotation.roe} = PKR ${row.sellingQuotation.baseAmount}; rounded per unit`);
      }
      },totals:()=>{this.pdf
        .customerLines(m, [
          { label: "Selling", value: b.sellingPrice.toFixed(2) },
          { label: "Discount", value: b.discount.toFixed(2) },
          { label: "Tax", value: b.tax.toFixed(2) },
          { label: "Net", value: b.net.toFixed(2) },
          { label: "Paid", value: b.paid.toFixed(2) },
          { label: "Balance", value: b.balance.toFixed(2) },
        ])
        .forEach((l) => doc.text(`${l.label}: ${l.value}`));
      }},brand);
    }, {template:"umrahBooking"});
  }

  @Get("umrah-voucher/:id")
  async umrahVoucher(
    @Param("id") id: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    return this.umrahBooking(id, mode, res, req);
  }

  @Get("hotel-voucher/:id")
  async hotelVoucher(
    @Param("id") id: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    await authorizeDocumentOwner(this.prisma, req.user, "hotelVoucher", id);
    const v = await this.prisma.hotelVoucher.findUnique({
      where: { id },
      include: { booking: { include: { hotel: true, customer: true } } },
    });
    if (!v) return res.status(404).send("Not found");
    const packageRef = await packageBillingReference(this.prisma, "HOTEL", v.booking.id);
    await assertHotelInvoiceQuotation(this.prisma, v.booking);
    const m = this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res, v.voucherNo, m, (doc,brand,layout) => {
      doc.fontSize(16).text(`Accommodation Voucher ${v.voucherNo}${v.booking.cancelledAt || v.booking.status === "CANCELLED" ? " - CANCELLED" : ""}`);
      if (packageRef) doc.text(`Billed through package ${packageRef}. Prices and receipts are recorded on the package invoice.`);
      drawProtectedBody(doc,layout,"hotelVoucher",{details:()=>{this.pdf.writeKV(doc, [
        ["Document no.", v.voucherNo],
        ["Hotel", v.booking.hotel.name],
        [
          "Dates",
          `${v.booking.checkIn.toDateString()} - ${v.booking.checkOut.toDateString()}`,
        ],
        ["Customer / PAX", v.booking.customer?.fullName ?? "-"],
      ]);
      }},brand);
    }, {template:"hotelVoucher"});
  }

  @Get("hotel-reservation/:id")
  async hotelReservation(
    @Param("id") id: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    await authorizeDocumentOwner(this.prisma, req.user, "hotelBooking", id);
    const b = await this.prisma.hotelBooking.findUnique({
      where: { id },
      include: {
        hotel: true,
        customer: true,
        staySegments: { orderBy: { checkIn: "asc" }, include: { hotel: true, rooms: { orderBy: { id: "asc" }, include: { pax: { include: { passenger: true } } } } } },
      },
    });
    if (!b) return res.status(404).send("Not found");
    const packageRef = await packageBillingReference(this.prisma, "HOTEL", b.id);
    const quotation = await assertHotelInvoiceQuotation(this.prisma, b);
    const m = this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res, b.bookingNumber, m, (doc,brand,layout) => {
      doc.fontSize(16).text(`Hotel Reservation ${b.bookingNumber}${b.cancelledAt || b.status === "CANCELLED" ? " - CANCELLED" : ""}`);
      drawProtectedBody(doc,layout,"hotelReservation",{details:()=>{this.pdf.writeKV(doc, [
        ["Document no.", b.bookingNumber],
        ["Hotel", b.hotel?.name],
        ["Check-in", b.checkIn?.toDateString?.() || ""],
        ["Check-out", b.checkOut?.toDateString?.() || ""],
        ["Customer", b.customer?.fullName ?? "-"],
      ]);
      },items:()=>{for (const [index, segment] of b.staySegments.entries()) {
        this.pdf.writeKV(doc, [
          [`Stay ${index + 1}`, `${segment.hotel.name} | ${segment.checkIn.toISOString().slice(0, 10)} to ${segment.checkOut.toISOString().slice(0, 10)}`],
          ...(segment.confirmationNo ? [["Stated confirmation", segment.confirmationNo] as [string, string]] : []),
          ...(segment.mealPlan ? [["Meal plan", segment.mealPlan] as [string, string]] : []),
          ...(segment.roomView ? [["Room view", segment.roomView] as [string, string]] : []),
          ...(segment.adultsPerRoom != null && segment.childrenPerRoom != null ? [["Guests per room", `${segment.adultsPerRoom} adults / ${segment.childrenPerRoom} children`] as [string, string]] : []),
          ...(segment.cancellationDeadline ? [["Stated cancellation deadline (UTC)", segment.cancellationDeadline.toISOString()] as [string, string]] : []),
          ...segment.rooms.filter(room => room.status !== "TRANSFERRED").map((room, roomIndex): [string, string] => [
            `Room ${roomIndex + 1}`,
            `${room.roomNumber || "Number to be confirmed"} | ${room.status} | Guests: ${room.pax.map(pax => pax.passenger.fullName).join(", ") || "Not allocated"}`,
          ]),
        ]);
      }
      },totals:()=>{if (packageRef) doc.text(`Billed through package ${packageRef}. Prices and receipts are recorded on the package invoice.`);
      if (!packageRef && m === "INCLUDED") for (const [index, row] of (quotation?.rows || []).entries()) if (row.nightlyPricing) {
        const original = row.nightlyPricing;
        doc.text(`Original priced stay ${index + 1}: ${original.nightly.selling.currency} ${original.nightly.selling.amount} per room/night x ${row.nights} nights x ${row.rooms} rooms = ${original.quotation.selling.amount}; ROE ${original.quotation.selling.roe}; PKR ${original.quotation.selling.baseAmount}`);
      }
      this.pdf.writeKV(doc, this.pdf.customerLines(packageRef ? "EXCLUDED" : m, [
        { label: "Selling", value: b.sellingPrice.toFixed(2) },
        { label: "Discount", value: b.discount.toFixed(2) },
        { label: "Tax", value: b.tax.toFixed(2) },
        { label: "Net total", value: b.net.toFixed(2) },
        { label: "Paid", value: b.paid.toFixed(2) },
        { label: "Balance", value: b.balance.toFixed(2) },
      ]).map(line => [line.label, line.value]));
      doc.fontSize(8).text("Agency reservation record. Supplier confirmation and settlement are separate.");
      }},brand);
    }, {template:"hotelReservation"});
  }

  @Get("transport-voucher/:id")
  async transportVoucher(
    @Param("id") id: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    await authorizeDocumentOwner(this.prisma, req.user, "transportVoucher", id);
    const v = await this.prisma.transportVoucher.findUnique({
      where: { id },
      include: { booking: true },
    });
    if (!v) return res.status(404).send("Not found");
    const itinerary = storedFlightLegs(v.booking.flightItinerary);
    const packageRef = await packageBillingReference(this.prisma, "TRANSPORT", v.booking.id);
    const cancellation = v.booking.invoiceId && (v.booking.status.toUpperCase() === "CANCELLED" || v.booking.foreignPricing != null) ? (await transportInvoiceDetails(this.prisma, req.user, v.booking.invoiceId)).cancellation : null;
    const m = this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res, v.voucherNo, m, (doc,brand,layout) => {
      doc.fontSize(16).text(`Transport Voucher ${v.voucherNo}${cancellation ? " - CANCELLED" : ""}`);
      if (packageRef) doc.text(`Billed through package ${packageRef}. Prices and receipts are recorded on the package invoice.`);
      drawProtectedBody(doc,layout,"transportVoucher",{details:()=>{this.pdf.writeKV(doc, [
        ["Document no.", v.voucherNo],
        ["Route", `${v.booking.pickup} -> ${v.booking.dropoff}`],
      ]);
      },items:()=>{this.writeFlightItinerary(doc, itinerary);
      }},brand);
    }, {template:"transportVoucher"});
  }

  @Get("transport-booking/:id")
  async transportBooking(
    @Param("id") id: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    await authorizeDocumentOwner(this.prisma, req.user, "transportBooking", id);
    const booking = await this.prisma.transportBooking.findUnique({
      where: { id },
      include: { customer: true },
    });
    if (!booking) return res.status(404).send("Not found");
    const packageRef = await packageBillingReference(this.prisma, "TRANSPORT", booking.id);
    const itinerary = storedFlightLegs(booking.flightItinerary);
    const quotation = readTransportQuotation(booking);
    const cancellation = booking.invoiceId ? (await transportInvoiceDetails(this.prisma, req.user, booking.invoiceId)).cancellation : null;
    const priceMode = this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res, booking.bookingNumber, priceMode, (doc,brand,layout) => {
      doc.fontSize(16).text(`Transport Booking ${booking.bookingNumber}${cancellation ? " - CANCELLED" : ""}`);
      drawProtectedBody(doc,layout,"transportBooking",{details:()=>{this.pdf.writeKV(doc, [
        ["Reference", booking.bookingNumber],
        ["Customer", booking.customer?.fullName || "-"],
        ["Pickup", booking.pickup || "-"],
        ["Drop-off", booking.dropoff || "-"],
        ["Trip date", booking.tripDate.toDateString()],
        ["Passengers", String(booking.paxCount)],
        ["Status", booking.status],
      ]);
      },items:()=>{this.writeFlightItinerary(doc, itinerary);
      },totals:()=>{this.writeTransportSettlement(doc,cancellation,booking.id,priceMode);
      if (quotation && priceMode === "INCLUDED") this.pdf.writeKV(doc, [[cancellation ? "Original selling quotation" : "Selling quotation", `${quotation.selling.currency} ${quotation.selling.amount}`], ["Selling ROE (PKR per unit)", quotation.selling.roe]]);
      if (packageRef) doc.text(`Billed through package ${packageRef}. Prices and receipts are recorded on the package invoice.`);
      this.pdf
        .customerLines(packageRef ? "EXCLUDED" : priceMode, [
          { label: cancellation ? "Original selling" : "Total", value: String(booking.sellingPrice) },
          { label: cancellation ? "Original received" : "Paid", value: String(booking.paid) },
        ])
        .forEach((line) => doc.text(`${line.label}: ${line.value}`));
      }},brand);
    }, {template:"transportBooking"});
  }

  @Get("ticket-invoice/:id")
  async ticketInvoice(
    @Param("id") id: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    requirePermission(req.user, "ticket.view");
    const t = await this.prisma.ticketSale.findUnique({
      where: { id, AND: ticketInvoiceWhere(req.user) },
      include: { customer: true, passenger: true, airline: true, pnr: { select: { pnr: true } } },
    });
    if (!t) throw new NotFoundException();
    const packageRef = await packageBillingReference(this.prisma, "TICKET", t.id);
    const itinerary = storedFlightLegs(t.sectors);
    const quotation = readForeignPricing(t.foreignPricing);
    const pricingSnapshot = readTicketPricing(t.ticketPricing);
    const detailedPricing = customerTicketPricing(pricingSnapshot);
    if (quotation && (quotation.buying.baseAmount !== t.cost.toFixed(2) || quotation.selling.baseAmount !== t.net.toFixed(2) || t.currency !== "PKR")) throw new BadRequestException("Saved ticket quotation needs review");
    if (pricingSnapshot && (!quotation || quotation.buying.amount !== pricingSnapshot.buying || quotation.selling.amount !== pricingSnapshot.selling)) throw new BadRequestException("Saved ticket price adjustments need review");
    const m = this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res, t.ticketNumber || t.id, m, (doc,brand,layout) => {
      doc.fontSize(16).text(`Ticket Invoice ${t.ticketNumber || t.id}${t.status === "CANCELLED" ? " - CANCELLED" : ""}`);
      drawProtectedBody(doc,layout,"ticketInvoice",{details:()=>{this.pdf.writeKV(doc, [
        ["PNR / ticket", `${t.pnr?.pnr || "-"} / ${t.ticketNumber || "-"}`],
        ["Customer", t.customer?.fullName ?? t.passenger?.fullName ?? "-"],
        ["Airline", t.airline?.name || t.flightNumber || "-"],
        ["Sector", t.sector || "-"],
        ["Currency", t.currency],
      ]);
      },items:()=>{this.writeFlightItinerary(doc, itinerary);
      },totals:()=>{
      if (m === "INCLUDED" && quotation) this.pdf.writeKV(doc, [["Selling quotation", `${quotation.selling.currency} ${quotation.selling.amount}`], ["Selling ROE (PKR per unit)", quotation.selling.roe]]);
      if (m === "INCLUDED" && detailedPricing && quotation) this.pdf.writeKV(doc, [
        ["Selling before adjustments", `${quotation.selling.currency} ${detailedPricing.sellingBase}`],
        ...[["Fare charge", detailedPricing.fareCharge.amount], ["Selling PSF", detailedPricing.psf], ["Party commission reduction", detailedPricing.partyCommission], ["Agreed withholding price adjustment", detailedPricing.partyWithholding]].filter(([, amount]) => amount !== "0.00").map(([label, amount]): [string, string] => [label, `${quotation.selling.currency} ${amount}`]),
      ]);
      if (packageRef) doc.text(`Billed through package ${packageRef}. Prices and receipts are recorded on the package invoice.`);
      this.pdf
        .customerLines(packageRef ? "EXCLUDED" : m, [
          ...(!detailedPricing ? [{ label: "Fare", value: String(t.fare) }, { label: "Tax", value: String(t.tax) }] : []),
          { label: "Net", value: String(t.net) },
          { label: "Paid", value: String(t.paidAmount) },
        ])
        .forEach((l) => doc.text(`${l.label}: ${l.value}`));
      }},brand);
    },{template:"ticketInvoice"});
  }

  @Get("ticket-refund/:id")
  async ticketRefund(
    @Param("id") id: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    await authorizeDocumentOwner(this.prisma, req.user, "ticketRefund", id);
    const r = await this.prisma.ticketRefund.findUnique({
      where: { id },
      include: { ticket: { include: { customer: true } } },
    });
    if (!r) return res.status(404).send("Not found");
    const m = this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res, r.id, m, (doc,brand,layout) => {
      doc.fontSize(16).text(`Ticket Refund ${r.id}`);
      drawProtectedBody(doc,layout,"ticketRefund",{details:()=>{this.pdf.writeKV(doc, [
        ["Ticket", r.ticket.ticketNumber || r.ticketId],
        ["Customer", r.ticket.customer?.fullName ?? "-"],
        ["Reason", r.reason || "-"],
        ["Date", r.refundedAt.toDateString()],
      ]);
      },totals:()=>{this.pdf
        .customerLines(m, [
          { label: "Refund amount", value: String(r.refundAmount) },
          { label: "Net refund", value: String(r.netRefund) },
        ])
        .forEach((l) => doc.text(`${l.label}: ${l.value}`));
      }},brand);
    },{template:"ticketRefund"});
  }

  @Get("service-invoice/:id")
  async serviceInvoice(
    @Param("id") id: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    await authorizeDocumentOwner(this.prisma, req.user, "serviceInvoice", id);
    const inv = await this.prisma.serviceInvoice.findUnique({
      where: { id },
      include: { customer: true, lines: true },
    });
    if (!inv) return res.status(404).send("Not found");
    const lineQuotations = readVisaLineQuotations(inv);
    const m = this.pdf.parseMode(mode);
    const pricing = readForeignPricing(inv.foreignPricing);
    return this.pdf.pipeA4(res, inv.invoiceNumber, m, (doc,brand,layout) => {
      doc.fontSize(16).text(`${inv.kind === "VISA" ? "Visa" : "Service"} Invoice ${inv.invoiceNumber}${inv.status === "CANCELLED" ? " - CANCELLED" : ""}`);
      if (inv.kind === "VISA") doc.fontSize(10).text("Financial invoice only. This document does not issue or verify a visa.");
      drawProtectedBody(doc,layout,"serviceInvoice",{details:()=>{this.pdf.writeKV(doc, [
        ["Document no.", inv.invoiceNumber],
        ["Date", inv.date.toDateString()],
        ["Customer", inv.customer?.fullName ?? "-"],
        ["Ledger currency", "PKR"],
      ]);
      if (pricing && m !== "EXCLUDED") this.pdf.writeKV(doc, [["Selling quotation", `${pricing.selling.currency} ${pricing.selling.amount}`], ["ROE (PKR per unit)", pricing.selling.roe], ["Converted selling (PKR)", pricing.selling.baseAmount]]);
      },items:()=>{inv.lines.forEach((l) => {
        const quote = lineQuotations.get(l.id);
        if (quote && m === "INCLUDED") this.pdf.writeKV(doc, [["Passenger selling quotation", `${quote.selling.currency} ${quote.selling.amount}`], ["Selling ROE (PKR per unit)", quote.selling.roe]]);
        if (inv.kind === "VISA" && l.visaDetails && typeof l.visaDetails === "object" && !Array.isArray(l.visaDetails)) {
          const details = l.visaDetails as Record<string, unknown>;
          this.pdf.writeKV(doc, Object.entries({ applicationNo: "Linked application", fullName: "Passenger", fatherName: "Father", phone: "Phone", passportNo: "Passport", country: "Country", visaType: "Visa type", visaNumber: "Recorded visa number", travelDate: "Travel date", exitDate: "Exit date" }).flatMap(([key, label]) => typeof details[key] === "string" && details[key] ? [[label, details[key] as string] as [string, string]] : []));
        }
        doc.text(
          `${l.description}  x${l.qty}${m === "EXCLUDED" ? "" : `  @ ${l.unitPrice.toFixed(2)}  = ${l.amount.toFixed(2)}`}`,
        );
      });
      },totals:()=>{this.pdf
        .customerLines(m, [
          { label: "Subtotal", value: inv.sellingPrice.toFixed(2) },
          { label: "Tax", value: inv.tax.toFixed(2) },
          { label: "Discount", value: inv.discount.toFixed(2) },
          { label: "Net", value: inv.net.toFixed(2) },
          { label: "Paid", value: inv.paid.toFixed(2) },
          { label: "Balance", value: inv.status === "CANCELLED" ? "0.00" : inv.net.minus(inv.paid).toFixed(2) },
        ])
        .forEach((x) => doc.text(`${x.label}: ${x.value}`));
      }},brand);
    },{template:"serviceInvoice"});
  }

  @Get("receipt-batch/:id")
  async receiptBatch(@Param("id") id: string, @Query("mode") mode: string, @Res() res: Response, @Req() req: Request & { user: AuthUser }) {
    const batch = await receiptBatchDetails(this.prisma, req.user, id), m = this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res, batch.batchNumber, m, (doc,brand,layout) => {
      doc.fontSize(16).text(`Receipt Batch ${batch.batchNumber}`);
      drawProtectedBody(doc,layout,"receiptBatch",{details:()=>{this.pdf.writeKV(doc, [["Date (UTC)", batch.createdAt.toISOString().slice(0, 10)], ["Customer", batch.customer.fullName], ["Branch", batch.branch.name], ["Method", batch.method], ["Currency", "PKR"]]);
      },items:()=>{for (const receipt of batch.receipts) {
        const invoice = receipt.serviceInvoice?.invoiceNumber || receipt.ticketSale?.ticketNumber || receipt.hotelBooking?.bookingNumber || receipt.transportBooking?.bookingNumber || receipt.booking?.bookingNumber || receipt.starBookingId || "Linked invoice";
        this.pdf.writeKV(doc, [["Receipt", receipt.receiptNo], ["Invoice", invoice]]);
        this.pdf.customerLines(m, [{ label: "Allocated receipt amount", value: receipt.amount.toFixed(2) }]).forEach(line => doc.text(`${line.label}: ${line.value}`));
      }
      },totals:()=>{this.pdf.customerLines(m, [{ label: "Total received", value: batch.amount.toFixed(2) }]).forEach(line => doc.text(`${line.label}: ${line.value}`));
      if (batch.notes) doc.text(batch.notes);
      }},brand);
    },{template:"receiptBatch"});
  }

  @Get("receipt/:id")
  async receipt(
    @Param("id") id: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    await authorizeDocumentOwner(this.prisma, req.user, "receipt", id);
    const r = await this.prisma.receipt.findUnique({
      where: { id },
      include: { customer: true, foreignAllocations: { select: { id: true }, take: 1 }, foreignPartialReceipt: { select: { id: true } } },
    });
    if (!r) return res.status(404).send("Not found");
    const foreign = r.foreignAllocations?.length || r.foreignPartialReceipt ? await foreignReceiptProjection(this.prisma, r.id) : null;
    const m = this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res, r.receiptNo, m, (doc,brand,layout) => {
      doc.fontSize(16).text(`Receipt ${r.receiptNo}`);
      drawProtectedBody(doc,layout,"receipt",{details:()=>{this.pdf.writeKV(doc, [
        ["Document no.", r.receiptNo],
        ["Date", r.date.toDateString()],
        ["Customer", r.customer?.fullName ?? "-"],
        ["Method", r.method],
        ...(foreign ? [["Settlement", foreign.settlementNumber], ["Invoice", foreign.reference]] as [string, string][] : []),
      ]);
      },totals:()=>{this.pdf
        .customerLines(m, [{ label: foreign ? "Received PKR (allocated share)" : "Amount", value: foreign?.receivedPKR ?? r.amount.toFixed(2) }])
        .forEach((l) => doc.text(`${l.label}: ${l.value}`));
      if (foreign && m === "INCLUDED") doc.text(`Quoted balance settled: ${foreign.currency} ${foreign.nativeAmount}; agreed settlement ROE ${foreign.roe}. This receipt is part of ${foreign.settlementNumber}.`);
      }},brand);
    },{template:"receipt"});
  }

  @Get("visa-application/:id")
  async visaApplication(
    @Param("id") id: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    await authorizeDocumentOwner(this.prisma, req.user, "visaApplication", id);
    const application = await this.prisma.visaApplication.findUnique({
      where: { id },
      include: { customer: true },
    });
    if (!application) return res.status(404).send("Not found");
    return this.pdf.pipeA4(
      res,
      application.applicationNo,
      "EXCLUDED",
      (doc,brand,layout) => {
        doc.fontSize(16).text(`Visa Application ${application.applicationNo}`);
        drawProtectedBody(doc,layout,"visaApplication",{details:()=>{this.pdf.writeKV(doc, [
          ["Reference", application.applicationNo],
          ["Customer", application.customer?.fullName || "-"],
          ["Destination", application.country],
          ["Category", application.category],
          ["Status", application.status],
        ]);
        }},brand);
        doc
          .fontSize(9)
          .text(
            "Application record only. This is not a visa or a guarantee of approval.",
          );
      },{template:"visaApplication"},
    );
  }

  @Get("transport-invoice/:id")
  async transportInvoice(@Param("id") id: string, @Query("mode") mode: string, @Res() res: Response, @Req() req: Request & { user: AuthUser }) {
    await authorizeDocumentOwner(this.prisma, req.user, "transportInvoice", id);
    const invoice = await transportInvoiceDetails(this.prisma, req.user, id);
    const quotations = new Map(invoice.bookings.map(booking => [booking.id, readTransportQuotation(booking)]));
    const packageRefs = new Map(await Promise.all(invoice.bookings.map(async booking => [booking.id, await packageBillingReference(this.prisma, "TRANSPORT", booking.id)] as const)));
    const itineraries = new Map(invoice.bookings.map(row => [row.id, storedFlightLegs(row.flightItinerary)]));
    const customers = await this.prisma.customer.findMany({ where: { id: { in: [...new Set(invoice.bookings.map(row => row.customerId).filter((v): v is string => !!v))] } }, select: { id: true, fullName: true } });
    const m = this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res, invoice.invoiceNumber, m, (doc,brand,layout) => {
      doc.fontSize(16).text(`Transport Invoice ${invoice.invoiceNumber}${invoice.cancellation ? " - CANCELLED" : ""}`);
      drawProtectedBody(doc,layout,"transportInvoice",{details:()=>{this.pdf.writeKV(doc, [["Entry date (UTC)", invoice.date.toISOString().slice(0, 10)], ["Currency", "PKR"]]);
      if (invoice.cancellation) {
        this.pdf.writeKV(doc, [["Cancellation reason", invoice.cancellation.reason], ["Recorded cancellation (UTC)", invoice.cancellation.cancelledAt]]);
        doc.text(invoice.cancellation.settlement ? "Customer refunds shown below are agency ledger records. Supplier reservations and external payment processing are separate." : "Recorded sale and cost entries cancelled. No automatic cash refund or supplier reservation cancellation is confirmed by this document.");
      }
      },items:()=>{for (const row of invoice.bookings) {
        this.pdf.writeKV(doc, [["Booking", row.bookingNumber], ["Customer", customers.find(customer => customer.id === row.customerId)?.fullName || "-"], ["Trip (UTC)", row.tripDate.toISOString().slice(0, 16).replace("T", " ")], ["Route", `${row.pickup || "-"} -> ${row.dropoff || "-"}`], ["Passengers", String(row.paxCount)], ["Vehicle", row.vehicleType || "-"], ["Driver", row.driverName || "-"], ["Driver contact", row.driverContact || "-"]]);
        this.writeFlightItinerary(doc, itineraries.get(row.id) || []);
        this.writeTransportSettlement(doc,invoice.cancellation,row.id,m);
        const quote = quotations.get(row.id);
        if (quote && m === "INCLUDED") this.pdf.writeKV(doc, [[invoice.cancellation ? "Original selling quotation" : "Selling quotation", `${quote.selling.currency} ${quote.selling.amount}`], ["Selling ROE (PKR per unit)", quote.selling.roe]]);
        if (packageRefs.get(row.id)) doc.text(`Billed through package ${packageRefs.get(row.id)}. Prices and receipts are recorded on the package invoice.`);
        this.pdf.customerLines(packageRefs.get(row.id) ? "EXCLUDED" : m, [{ label: invoice.cancellation ? "Original selling" : "Selling", value: row.sellingPrice.toFixed(2) }, { label: invoice.cancellation ? "Original received" : "Paid", value: row.paid.toFixed(2) }, { label: "Balance", value: invoice.cancellation ? "0.00" : row.sellingPrice.minus(row.paid).toFixed(2) }]).forEach(value => doc.text(`${value.label}: ${value.value}`));
      }
      },totals:()=>{// Display aggregates may exceed one booking's Decimal(18,2) storage limit.
      const DisplayDecimal = Prisma.Decimal.clone({ precision: 50 });
      const selling = invoice.bookings.reduce((sum, row) => sum.plus(row.sellingPrice.toString()), new DisplayDecimal(0));
      const paid = invoice.bookings.reduce((sum, row) => sum.plus(row.paid.toString()), new DisplayDecimal(0));
      const hasPackageBookings = [...packageRefs.values()].some(Boolean);
      if (hasPackageBookings) doc.text("This document includes package-billed operational bookings; refer to their package invoices for complete totals.");
      this.pdf.customerLines(hasPackageBookings ? "EXCLUDED" : m, [{ label: invoice.cancellation ? "Original invoice total" : "Invoice total", value: selling.toFixed(2) }, { label: invoice.cancellation ? "Original received total" : "Invoice paid", value: paid.toFixed(2) }, { label: "Invoice balance", value: invoice.cancellation ? "0.00" : selling.minus(paid).toFixed(2) }]).forEach(value => doc.text(`${value.label}: ${value.value}`));
      if (invoice.notes) doc.text(invoice.notes);
      }},brand);
    }, {template:"transportInvoice"});
  }

  @Get("ticket-seat-booking/:id")
  @RequirePermission("ticket.view")
  async ticketSeatBooking(@Param("id") id: string, @Res() res: Response, @Req() req: Request & { user: AuthUser }) {
    const row = await ticketSeatBookingDetails(this.prisma, req.user, id);
    const flights = groupFlightSnapshot(row.flightItinerary);
    return this.pdf.pipeA4(res, row.bookingNumber, "EXCLUDED", (doc,brand,layout) => {
      doc.fontSize(16).text(`Group Seat Record ${row.bookingNumber} - ${row.status}`);
      doc.text("Recorded agency seat allocation only. This is not an issued ticket, payment receipt or airline/supplier confirmation.");
      drawProtectedBody(doc,layout,"ticketSeatBooking",{details:()=>{this.pdf.writeKV(doc, [["Booking", row.bookingNumber], ["Status", row.status], ["Customer", row.customer.fullName], ["Group", row.group.groupNumber], ["Sector", row.group.sector || "-"], ["Departure (UTC)", row.group.departureDate?.toISOString().slice(0, 10) || "Not recorded"], ["Seats", String(row.seats)], ["Created (UTC)", row.createdAt.toISOString()], ["Updated (UTC)", row.updatedAt.toISOString()]]);
      if (row.status === "HELD") doc.text("Held until manually confirmed or released. No automatic expiry is recorded.");
      if (row.status === "RELEASED") doc.text("These seats have been released. This record is retained for history only.");
      },items:()=>{if (flights.length) { doc.text("Itinerary recorded at reservation (UTC)"); this.writeFlightItinerary(doc, flights); }
      if (row.notes) doc.text(row.notes);
      }},brand);
    }, {template:"ticketSeatBooking"});
  }

  @Get("salary-slip/:id")
  async salary(
    @Param("id") id: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    await authorizeDocumentOwner(this.prisma, req.user, "salarySlip", id);
    const s = await this.prisma.salarySlip.findUnique({
      where: { id },
      include: { employee: true },
    });
    if (!s) return res.status(404).send("Not found");
    const m = this.pdf.parseMode(mode);
    return this.pdf.pipeA4(res, s.slipNo, m, (doc,brand,layout) => {
      doc.fontSize(16).text(`Salary Slip ${s.slipNo}`);
      drawProtectedBody(doc,layout,"salarySlip",{details:()=>{doc.text(s.employee.fullName);
      },totals:()=>{this.pdf
        .customerLines(m, [{ label: "Net", value: String(s.net) }])
        .forEach((l) => doc.text(`${l.label}: ${l.value}`));
      }},brand);
    }, {template:"salarySlip"});
  }

  @Get("invoice/:bookingId")
  async invoice(
    @Param("bookingId") bookingId: string,
    @Query("mode") mode: string,
    @Res() res: Response,
    @Req() req: Request & { user: AuthUser },
  ) {
    return this.umrahBooking(bookingId, mode, res, req);
  }
}
