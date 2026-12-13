import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Response } from "express";
import type { DocumentPdfService } from "../documents/document-pdf.service";

type PrintableReport = {
  rows: Record<string, unknown>[]; total: number; dateBasis?: string;
  check?: { positionBalanced?: boolean; positionDifference?: string };
};

function text(value: unknown): string {
  if (value == null) return "-";
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (Prisma.Decimal.isDecimal(value)) return value.toString();
  if (typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return String(value);
  throw new BadRequestException("This report contains a value that cannot be printed safely; use its supported export");
}

export async function printAccountingReport(pdf: DocumentPdfService, response: Response, key: string, title: string, report: PrintableReport, query: Record<string, string>) {
  // Preflight before creating the PDF or sending headers. Never silently print a page subset.
  if (report.total !== report.rows.length || report.rows.length > 250) throw new BadRequestException("Print at most 250 complete report rows; narrow the filters or use CSV");
  const columns = [...new Set(report.rows.flatMap(row => Object.keys(row)))];
  if (columns.length > 40 || columns.length * report.rows.length > 6000) throw new BadRequestException("Report is too wide to print; narrow the filters or use CSV");
  let characters = 0;
  const rows = report.rows.map(row => columns.map(column => {
    const value = text(row[column]);
    characters += column.length + value.length;
    if (column.length > 100 || value.length > 4000 || characters > 150000) throw new BadRequestException("Report text is too large to print; narrow the filters or use CSV");
    return [column.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " "), value] as [string, string];
  }));
  return pdf.pipeA4(response, `report-${key}`, "INCLUDED", doc => {
    doc.font("Helvetica-Bold").fontSize(17).text(title);
    doc.font("Helvetica").fontSize(9).text("Internal report. May contain supplier costs and other confidential accounting values. Not a customer invoice or payment confirmation.");
    if (query.from || query.to) doc.moveDown(0.5).text(`Selected dates: ${query.from || "not specified"} through ${query.to || "not specified"}.`);
    if (report.dateBasis) doc.moveDown(0.5).text(report.dateBasis);
    doc.moveDown(0.5).text(`${report.total} result rows. All matching rows are included; no additional totals or currency conversions are calculated for this printout.`);
    if (report.check?.positionBalanced === false) doc.moveDown().text(`WARNING: The posted ledger does not reconcile. Difference: ${report.check.positionDifference}. Review the underlying journals.`);
    if (!rows.length) doc.moveDown().text("No records match this report.");
    rows.forEach((row, index) => {
      doc.font("Helvetica").fontSize(10);
      const recordHeight = 45 + row.reduce((sum, [label, value]) => sum + (value.length > 400
        ? doc.heightOfString(value, { width: 511 }) + doc.heightOfString(label, { width: 511 }) + 20
        : Math.max(22, doc.heightOfString(value, { width: 352 }) + 12, doc.heightOfString(label, { width: 135 }) + 12) + 3), 0);
      const bottom = doc.page.height - doc.page.margins.bottom;
      // Keep a record together whenever it fits a fresh branded page.
      if ((recordHeight <= bottom - 172 && doc.y + recordHeight > bottom) || doc.y > bottom - 65) doc.addPage();
      doc.moveDown().font("Helvetica-Bold").fontSize(10).text(`Record ${index + 1} of ${rows.length}`);
      pdf.writeKV(doc, row);
    });
  }, { includeCompanyTerms: false, internalReport: true });
}
