export type ProtectedDocumentFamily="serviceInvoice"|"receipt"|"ticketInvoice"|"ticketRefund"|"receiptBatch"|"financialAction"|"supplierForeignPartial"|"invoiceForeignRefund"|"umrahBooking"|"hotelVoucher"|"hotelReservation"|"transportVoucher"|"transportBooking"|"visaApplication"|"transportInvoice"|"ticketSeatBooking"|"salarySlip";
export const protectedDocumentTitles:Record<ProtectedDocumentFamily,string>;
export const protectedDocumentFamilies:Record<ProtectedDocumentFamily,QuotationBlock[]>;
export type DocumentPage={size:"A4"|"A5"|"LETTER";orientation:"portrait"|"landscape"};
export type DocumentLayout=Partial<Record<ProtectedDocumentFamily,QuotationTemplate>>&{quotationPage?:DocumentPage;documentPages?:Partial<Record<ProtectedDocumentFamily,DocumentPage>>;quotation?:QuotationTemplate;palette:"classic"|"ocean"|"forest";tagline:string;agencySignature:string;customerSignature:string};
export const documentLayoutSlug:"document-layout";
export const defaultDocumentLayout:DocumentLayout;
export function parseDocumentLayout(value:unknown):DocumentLayout;
export function documentLayoutPalette(value?:DocumentLayout):{header:string;accent:string;line:string};

export type QuotationBlock="details"|"items"|"totals"|"terms";
export type QuotationTemplate={order:QuotationBlock[];subheading:string};
export const quotationBlocks:QuotationBlock[];
export const defaultQuotationTemplate:QuotationTemplate;
export function moveQuotationBlock(order:QuotationBlock[],from:QuotationBlock,to:QuotationBlock):QuotationBlock[];
