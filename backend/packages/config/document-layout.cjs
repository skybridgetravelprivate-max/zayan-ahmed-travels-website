"use strict";
const documentLayoutSlug="document-layout";
const defaultDocumentLayout={palette:"classic",tagline:"Your Journey, Our Responsibility.",agencySignature:"Authorized agency signatory",customerSignature:"Customer / traveller acknowledgement"};
const documentPalettes={classic:{header:"#123e63",accent:"#f6a34b",line:"#e9953b"},ocean:{header:"#0c4a6e",accent:"#a5f3fc",line:"#67e8f9"},forest:{header:"#052e16",accent:"#bbf7d0",line:"#86efac"}};
function parseDocumentLayout(value){
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>!Object.hasOwn(defaultDocumentLayout,k))||typeof value.palette!=="string"||!Object.hasOwn(documentPalettes,value.palette))throw new Error("Use approved document layout fields and palette");
 const result={palette:value.palette};
 for(const [key,max] of [["tagline",80],["agencySignature",60],["customerSignature",60]]){
 const text=value[key];if(typeof text!=="string"||text.length>max||/[^\x20-\x7E]|[<>]/.test(text)||((key==="agencySignature"||key==="customerSignature")&&!text.trim()))throw new Error("Use bounded printable English document labels for the existing PDF font");result[key]=text.trim();
 }return result;
}
function documentLayoutPalette(value){return documentPalettes[value?.palette??"classic"]??documentPalettes.classic;}
module.exports={documentLayoutSlug,defaultDocumentLayout,parseDocumentLayout,documentLayoutPalette};
