import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Response } from "express";
import type { DocumentPdfService } from "../documents/document-pdf.service";

export async function printCustomerInvoices(pdf: DocumentPdfService, response: Response, rows: Record<string, unknown>[], query: Record<string, string>) {
  if (rows.length > 1000) throw new BadRequestException("Print at most 1000 invoices; narrow the dates or use CSV");
  const debit = rows.reduce((sum, row) => sum.plus(String(row.debit)), new Prisma.Decimal(0));
  const credit = rows.reduce((sum, row) => sum.plus(String(row.credit)), new Prisma.Decimal(0));
  return pdf.pipeA4(response, "combined-customer-invoices", "INCLUDED", doc => {
    doc.font("Helvetica-Bold").fontSize(17).text("Combined customer invoice statement");
    doc.font("Helvetica").fontSize(9).text(`First sale: ${query.from} through ${query.to} (UTC). Credits recorded through ${query.to}.`);
    doc.moveDown(0.5);
    if (rows.length) pdf.writeKV(doc, [["Customer", String(rows[0].customer)], ["Customer account", String(rows[0].customerNumber)], ["Ledger currency (company base)", String(rows[0].currency)]]);
    doc.font("Helvetica").fontSize(9).text("A read-only statement of linked posted invoices. Credits include allocated receipts, refunds and reversals. Unallocated credits are excluded. No new invoice or payment is created.");
    if (!rows.length) doc.moveDown().text("No posted invoices match this customer and period.");
    for (const row of rows) pdf.writeKV(doc, [[`${row.service} | ${row.saleDate} | ${row.invoice}`, `Debit ${row.debit} | Credit ${row.credit} | Balance ${row.balance}`]]);
    pdf.writeKV(doc, [["Total receivable debits", debit.toFixed(2)], ["Total allocated credits", credit.toFixed(2)], ["Balance for selected invoices", debit.minus(credit).toFixed(2)]]);
  }, { includeCompanyTerms: false });
}
