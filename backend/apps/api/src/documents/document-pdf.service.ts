import {protectedDocumentFamilies,parseDocumentLayout,documentLayoutPalette,type ProtectedDocumentFamily,type DocumentLayout} from "../../../../packages/config/document-layout.cjs";
import { Injectable } from "@nestjs/common";
import PDFDocument from "pdfkit";
import type { Response } from "express";
import { PrismaService } from "../common/prisma.service";
import { safeDownloadName } from "../common/storage-path";
import { agencyBrand } from "../../../../packages/config/agency-brand.cjs";

export type PriceMode = "INCLUDED" | "EXCLUDED";
export type Brand = { name: string; address?: string | null; phone?: string | null; email?: string | null; website?: string | null; terms?: string | null };
const CONFIDENTIAL = /cost|commission|profit|markup|cogs|supplier/i;
const blue = "#123e63";

@Injectable()
export class DocumentPdfService {
  constructor(private prisma: PrismaService) {}
  async company() { return this.prisma.companySettings.findFirst(); }
  parseMode(raw?: string): PriceMode { return String(raw || "").toUpperCase() === "EXCLUDED" ? "EXCLUDED" : "INCLUDED"; }

  async pipeA4(res: Response, filename: string, mode: PriceMode, draw: (doc: PDFKit.PDFDocument, co: Brand, layout?:DocumentLayout) => void, options: { includeCompanyTerms?: boolean; download?: boolean; internalReport?: boolean; layoutOverride?:DocumentLayout; template?:"quotation"|ProtectedDocumentFamily } = {}) {
    const co = await this.company();
    const layoutRow=options.layoutOverride?null:await this.prisma.cmsPage?.findUnique({where:{slug:"document-layout"},select:{status:true,published:true}});
    const layout=options.layoutOverride?parseDocumentLayout(options.layoutOverride):layoutRow?.status==="PUBLISHED"?parseDocumentLayout((layoutRow.published as unknown as {documentLayout:unknown})?.documentLayout):undefined;
    const palette=documentLayoutPalette(layout);
    const brand: Brand = {
      name: co?.companyName?.trim() || agencyBrand.name,
      address: co?.address?.trim() || agencyBrand.address,
      phone: co?.phone?.trim() || agencyBrand.phone,
      email: co?.email?.trim() || agencyBrand.email,
      website: co?.website?.trim() || agencyBrand.website,
      terms: co?.terms,
    };
    const documentPage=options.template==="quotation"?layout?.quotationPage:options.template?layout?.documentPages?.[options.template]:undefined;
    const doc = new PDFDocument({ size: documentPage?.size??"A4", layout:documentPage?.orientation??"portrait", margins: { top: 166, bottom: 64, left: 42, right: 42 }, bufferPages: true, info: { Title: filename, Author: brand.name } });
    const header = () => {
      const right=documentPage?doc.page.width-42:553,width=right-42;
      doc.save();
      doc.rect(0, 0, doc.page.width, 80).fill(palette.header);
      doc.roundedRect(42, 22, 38, 38, 8).lineWidth(1).strokeColor(palette.line).stroke();
      doc.font("Helvetica-Bold").fontSize(15).fillColor(palette.accent).text("ZA", 49, 33, { width: 28, lineBreak: false });
      doc.fillColor("#ffffff").fontSize(14).text(brand.name, 94, 24, { width: right-94, height: 32, ellipsis: true });
      doc.font("Helvetica").fontSize(8).fillColor("#e1eaf1").text(layout?.tagline ?? agencyBrand.tagline, 94, 60, { width: right-94 });
      doc.fillColor("#455668").fontSize(8).text(brand.address || "", 42, 93, { width, height: 20, ellipsis: true });
      doc.fontSize(7.5).text([brand.phone, brand.email, brand.website].filter(Boolean).join("  |  "), 42, 117, { width, height: 18, ellipsis: true });
      doc.fillColor(blue).fontSize(8).text(`${options.internalReport ? "INTERNAL ACCOUNTING REPORT" : mode === "EXCLUDED" ? "PRICE EXCLUDED" : "PRICE INCLUDED"}  |  Generated ${new Date().toISOString().slice(0, 10)} (UTC)`, 42, 141, { width });
      doc.moveTo(42, 155).lineTo(right, 155).strokeColor(palette.line).lineWidth(2).stroke();
      doc.restore(); doc.x = 42; doc.y = 172; doc.font("Helvetica").fontSize(10).fillColor("#172536");
    };
    header(); doc.on("pageAdded", header);
    try {
      draw(doc, brand,layout);
      if (brand.terms && options.includeCompanyTerms !== false && !(options.template&&layout?.[options.template])) {
        doc.moveDown().font("Helvetica-Bold").fontSize(9).fillColor(blue).text("Terms & instructions");
        doc.font("Helvetica").fontSize(8).fillColor("#455668").text(String(brand.terms).slice(0, 1200));
      }
      if (!options.internalReport) {
      const signatureHeight = doc.currentLineHeight() * 2 + 44;
      if (doc.y + signatureHeight > doc.page.height - doc.page.margins.bottom) doc.addPage();
      doc.moveDown(2);
      const y = doc.y,right=documentPage?doc.page.width-42:553,leftEnd=documentPage?42+(right-42)*0.4:232,rightStart=documentPage?42+(right-42)*0.56:330;
      doc.moveTo(42, y + 25).lineTo(leftEnd, y + 25).strokeColor("#8998a6").lineWidth(0.6).stroke();
      doc.moveTo(rightStart, y + 25).lineTo(right, y + 25).stroke();
      doc.font("Helvetica").fontSize(8).fillColor(blue).text(layout?.agencySignature ?? "Authorized agency signatory", 42, y + 32, { width: leftEnd-42, height:22, ellipsis:true });
      doc.text(layout?.customerSignature ?? "Customer / traveller acknowledgement", rightStart, y + 32, { width: right-rightStart, height:22, ellipsis:true });
      }
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        const bottom = doc.page.margins.bottom,right=documentPage?doc.page.width-42:553,width=right-42;
        doc.page.margins.bottom = 0;
        doc.moveTo(42, doc.page.height - 47).lineTo(right, doc.page.height - 47).strokeColor(layout?palette.line:"#d9e2e9").stroke();
        doc.font("Helvetica").fontSize(7).fillColor("#617182").text(`${brand.name}  |  Page ${i + 1} of ${range.count}`, 42, doc.page.height - 35, { width, align: "center", lineBreak: false });
        doc.page.margins.bottom = bottom;
      }
    } catch (error) { doc.destroy(); throw error; }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${options.download ? "attachment" : "inline"}; filename="${safeDownloadName(filename)}.pdf"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    doc.on("error", () => res.destroy());
    doc.pipe(res); doc.end();
  }

  customerLines(mode: PriceMode, lines: { label: string; value: string }[]) {
    return mode === "EXCLUDED" ? [] : lines.filter(line => !CONFIDENTIAL.test(line.label));
  }
  writeKV(doc: PDFKit.PDFDocument, rows: [string, string][]) {
    doc.moveDown(0.5);
    for (const [label, value] of rows) {
      const text = value || "-";
      if (text.length > 400) {
        doc.font("Helvetica-Bold").fontSize(8).fillColor(blue).text(label.toUpperCase());
        doc.font("Helvetica").fontSize(10).fillColor("#172536").text(text).moveDown(0.5);
        continue;
      }
      doc.font("Helvetica").fontSize(10);
      const width=Math.min(511,doc.page.width-84),valueX=42+Math.min(150,Math.floor(width*0.3)),valueWidth=width-(valueX-42)-9,labelWidth=valueX-66;
      const height = Math.max(22, doc.heightOfString(text, { width: valueWidth }) + 12, doc.heightOfString(label, { width: labelWidth+9 }) + 12);
      if (doc.y + height > doc.page.height - doc.page.margins.bottom) doc.addPage();
      const y = doc.y;
      doc.rect(42, y, width, height).fill("#f1f5f8");
      doc.font("Helvetica-Bold").fontSize(8).fillColor(blue).text(label, 51, y + 6, { width: labelWidth });
      doc.font("Helvetica").fontSize(10).fillColor("#172536").text(text, valueX, y + 5, { width: valueWidth });
      doc.x = 42; doc.y = y + height + 3;
    }
    doc.font("Helvetica").fontSize(10).fillColor("#172536").moveDown(0.5);
  }
}

export type QuotationPrintData={number:string;date:string;currency:string;customer:string;items:{description:string;quantity:string;selling:string}[];totals:{label:string;value:string}[];terms?:string|null};
/** Approved bindings only. Templates reorder sections, never select a source, change money or hide required blocks. */
export function drawQuotation(doc:PDFKit.PDFDocument,pdf:Pick<DocumentPdfService,"writeKV"|"customerLines">,data:QuotationPrintData,mode:PriceMode,brand?:Brand,layout?:DocumentLayout){
 doc.fontSize(16).text("Quotation "+data.number);
 if(layout?.quotation?.subheading)doc.fontSize(10).text(layout.quotation.subheading);
 const sections={
 details:()=>pdf.writeKV(doc,[["Document no.",data.number],["Date",data.date],["Currency",data.currency],["Customer",data.customer]]),
 items:()=>{doc.fontSize(10);doc.moveDown();data.items.forEach(item=>doc.text(item.description+"  x"+item.quantity+(mode==="EXCLUDED"?"":"  "+item.selling)));},
 totals:()=>{doc.fontSize(10);pdf.customerLines(mode,data.totals).forEach(line=>doc.text(line.label+": "+line.value));},
 terms:()=>{if(!layout?.quotation)return;for(const [label,value] of [["Quotation terms",mode==="INCLUDED"?data.terms:undefined],["Terms & instructions",brand?.terms]]){if(value){doc.moveDown().font("Helvetica-Bold").fontSize(9).text(label!);doc.font("Helvetica").fontSize(8).text(String(value).slice(0,1200));}}},
 };
 for(const block of layout?.quotation?.order??["details","items","totals","terms"])sections[block]();
}

/** Mandatory server-owned sections; no arbitrary field/source/formula selection. */
export function drawProtectedBody(doc:PDFKit.PDFDocument,layout:DocumentLayout|undefined,family:ProtectedDocumentFamily,sections:{details:()=>void;items?:()=>void;totals?:()=>void},brand?:Brand){
 const template=layout?.[family];
 if(template?.subheading)doc.fontSize(10).text(template.subheading);
 for(const block of template?.order??protectedDocumentFamilies[family]){
 if(template)doc.font("Helvetica").fontSize(10);
 if(block==="terms"){if(template&&brand?.terms){doc.moveDown().font("Helvetica-Bold").fontSize(9).text("Terms & instructions");doc.font("Helvetica").fontSize(8).text(brand.terms.slice(0,1200));}}
 else sections[block as keyof typeof sections]?.();
 }
}
