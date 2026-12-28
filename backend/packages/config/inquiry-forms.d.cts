export type InquiryQuestion = {id:string;kind:"text"|"select"|"checkbox"|"number"|"date";label:string;required:boolean;options?:string[]};
export type InquiryForm = {service:"umrah"|"visa"|"tour"|"transport";title:string;questions:InquiryQuestion[]};
export const inquiryFormServices: readonly InquiryForm["service"][];
export function parseInquiryForms(value:unknown):InquiryForm[];
export function validateInquiryAnswers(form:InquiryForm|undefined,body:unknown):{ok:true;notes:string}|{ok:false;status:number;error:string;fields?:Record<string,string>};
