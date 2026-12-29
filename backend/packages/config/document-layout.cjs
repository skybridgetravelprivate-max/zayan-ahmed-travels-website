"use strict";
const documentLayoutSlug="document-layout";
const protectedDocumentFamilies={serviceInvoice:["details","items","totals","terms"],receipt:["details","totals","terms"],ticketInvoice:["details","items","totals","terms"],ticketRefund:["details","totals","terms"],receiptBatch:["details","items","totals","terms"]};
Object.assign(protectedDocumentFamilies,{"financialAction":["details","totals","terms"],"supplierForeignPartial":["details","totals"],"invoiceForeignRefund":["details","items","terms"],"umrahBooking":["details","items","totals","terms"],"hotelVoucher":["details","terms"],"hotelReservation":["details","items","totals","terms"],"transportVoucher":["details","items","terms"],"transportBooking":["details","items","totals","terms"],"visaApplication":["details","terms"],"transportInvoice":["details","items","totals","terms"],"ticketSeatBooking":["details","items","terms"],"salarySlip":["details","totals","terms"]});
const protectedDocumentTitles={serviceInvoice:'Service invoice',receipt:'Receipt',ticketInvoice:'Ticket invoice',ticketRefund:'Ticket refund',receiptBatch:'Receipt batch',financialAction:'Financial confirmation',supplierForeignPartial:'Supplier payment report',invoiceForeignRefund:'Foreign invoice refund',umrahBooking:'Umrah or package voucher',hotelVoucher:'Accommodation voucher',hotelReservation:'Hotel reservation',transportVoucher:'Transport voucher',transportBooking:'Transport booking',visaApplication:'Visa application',transportInvoice:'Transport invoice',ticketSeatBooking:'Group seat record',salarySlip:'Salary slip'};
const quotationBlocks=["details","items","totals","terms"];
const defaultQuotationTemplate={order:[...quotationBlocks],subheading:""};
function parseQuotationTemplate(value,blocks=quotationBlocks){
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>!["order","subheading"].includes(k))||!Array.isArray(value.order)||value.order.length!==blocks.length||new Set(value.order).size!==blocks.length||value.order.some(k=>!blocks.includes(k))||typeof value.subheading!=="string"||value.subheading.length>80||/[^\x20-\x7E]|[<>]/.test(value.subheading))throw new Error("Use each protected quotation block once and a printable English subheading");
 return {order:[...value.order],subheading:value.subheading.trim()};
}
function moveQuotationBlock(order,from,to){const a=order.indexOf(from),b=order.indexOf(to);if(a<0||b<0||a===b)return order;const next=[...order];next.splice(a,1);next.splice(b,0,from);return next;}
const defaultDocumentLayout={palette:"classic",tagline:"Your Journey, Our Responsibility.",agencySignature:"Authorized agency signatory",customerSignature:"Customer / traveller acknowledgement"};
const documentPalettes={classic:{header:"#123e63",accent:"#f6a34b",line:"#e9953b"},ocean:{header:"#0c4a6e",accent:"#a5f3fc",line:"#67e8f9"},forest:{header:"#052e16",accent:"#bbf7d0",line:"#86efac"}};
function parseDocumentLayout(value){
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>![...Object.keys(defaultDocumentLayout),"quotation",...Object.keys(protectedDocumentFamilies)].includes(k))||typeof value.palette!=="string"||!Object.hasOwn(documentPalettes,value.palette))throw new Error("Use approved document layout fields and palette");
 const result={palette:value.palette};
 for(const [key,max] of [["tagline",80],["agencySignature",60],["customerSignature",60]]){
 const text=value[key];if(typeof text!=="string"||text.length>max||/[^\x20-\x7E]|[<>]/.test(text)||((key==="agencySignature"||key==="customerSignature")&&!text.trim()))throw new Error("Use bounded printable English document labels for the existing PDF font");result[key]=text.trim();
 }if(value.quotation!==undefined)result.quotation=parseQuotationTemplate(value.quotation);for(const [family,blocks] of Object.entries(protectedDocumentFamilies))if(value[family]!==undefined)result[family]=parseQuotationTemplate(value[family],blocks);return result;
}
function documentLayoutPalette(value){return documentPalettes[value?.palette??"classic"]??documentPalettes.classic;}
module.exports={protectedDocumentTitles,protectedDocumentFamilies,documentLayoutSlug,defaultDocumentLayout,parseDocumentLayout,documentLayoutPalette,quotationBlocks,defaultQuotationTemplate,moveQuotationBlock};
