export type InquiryQuestion = {id:string;kind:"text"|"select"|"checkbox"|"number"|"date";label:string;required:boolean;options?:string[];minimum?:string;maximum?:string;maxLength?:number;showWhen?:{questionId:string;equals:string|boolean}};
export type InquiryForm = {service:"umrah"|"visa"|"tour"|"transport";title:string;questions:InquiryQuestion[]};
export const inquiryFormServices: readonly InquiryForm["service"][];
export function parseInquiryForms(value:unknown):InquiryForm[];
export function validateInquiryAnswers(form:InquiryForm|undefined,body:unknown):{ok:true;notes:string}|{ok:false;status:number;error:string;fields?:Record<string,string>};

export function inquiryQuestionVisible(question:Pick<InquiryQuestion,"showWhen">,answers:Record<string,unknown>):boolean;

export function parseQuestions(value:unknown,limit?:number):InquiryQuestion[];
export function validateQuestionAnswers(questions:InquiryQuestion[],answers:unknown):ReturnType<typeof validateInquiryAnswers>;

export function moveInquiryQuestion<T extends {id:string;showWhen?:{questionId:string}}>(questions:T[],from:number,to:number):T[];
