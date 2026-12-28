"use strict";
const inquiryFormServices = ["umrah", "visa", "tour", "transport"];
function object(value,keys){if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))throw new Error("Invalid inquiry form configuration");return value;}
function text(value,max){if(typeof value!=="string"||!value.trim()||value.length>max||/[\u0000-\u001f<>]/.test(value))throw new Error("Use short plain-text inquiry labels");return value.trim();}
function parseInquiryForms(value){
 if(!Array.isArray(value)||value.length>4)throw new Error("Configure up to four service inquiry forms");
 const services=new Set();
 return value.map(raw=>{
 const f=object(raw,["service","title","questions"]);
 if(!inquiryFormServices.includes(f.service)||services.has(f.service)||!Array.isArray(f.questions)||f.questions.length>4)throw new Error("Invalid or duplicate inquiry service");
 services.add(f.service);const ids=new Set();
 return {service:f.service,title:text(f.title,80),questions:f.questions.map(rawQuestion=>{
 const q=object(rawQuestion,["id","kind","label","required","options"]);
 if(typeof q.id!=="string"||!/^q-[a-z0-9-]{1,32}$/.test(q.id)||ids.has(q.id)||!["text","select","checkbox","number","date"].includes(q.kind)||typeof q.required!=="boolean")throw new Error("Invalid inquiry question");
 ids.add(q.id);const result={id:q.id,kind:q.kind,label:text(q.label,60),required:q.required};
 if(q.kind==="select"){
 if(!Array.isArray(q.options)||q.options.length<1||q.options.length>8)throw new Error("Choose one to eight inquiry options");
 result.options=q.options.map(v=>text(v,60));if(new Set(result.options).size!==result.options.length)throw new Error("Inquiry options must be unique");
 }else if(q.options!==undefined)throw new Error("Only dropdown questions accept options");
 return result;
 })};
 });
}
/** Current published definition is authoritative; browser definitions are only stale-form proofs. */
function validateInquiryAnswers(form,body){
 const definition=JSON.stringify(form??null);
 const proof=body?.formDefinition;
 if((proof??"null")!==definition)return {ok:false,status:409,error:"This inquiry form changed. Refresh the page and review your answers before submitting."};
 const answers=body?.answers??{};
 if(!answers||typeof answers!=="object"||Array.isArray(answers)||Object.keys(answers).some(id=>!form?.questions.some(q=>q.id===id)))return {ok:false,status:400,error:"Unexpected inquiry answer."};
 const fields={};const lines=[];
 for(const q of form?.questions??[]){
 const value=answers[q.id];const key="question-"+q.id;
 if(q.kind==="checkbox"){
 if(value!==undefined&&typeof value!=="boolean")fields[key]="Choose a valid checkbox value.";
 else if(q.required&&value!==true)fields[key]="This selection is required.";
 else if(value===true)lines.push(q.label+": Yes");
 }else{
 if(value!==undefined&&(typeof value!=="string"||value.length>120||/[\u0000-\u001f]/.test(value)))fields[key]="Use up to 120 characters on one line.";
 else {const answer=(value??"").trim();if(q.required&&!answer)fields[key]="Answer this question.";
 else if(answer&&q.kind==="number"&&!/^-?(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(answer))fields[key]="Use a decimal number with up to nine whole digits and two decimal places.";
 else if(answer&&q.kind==="date"&&(!/^\d{4}-\d{2}-\d{2}$/.test(answer)||!Number.isFinite(Date.parse(answer+"T00:00:00Z"))||new Date(answer+"T00:00:00Z").toISOString().slice(0,10)!==answer||answer<"1900-01-01"||answer>"2199-12-31"))fields[key]="Use a valid calendar date from 1900 to 2199.";
 else if(answer&&q.kind==="select"&&!q.options.includes(answer))fields[key]="Choose one of the listed options.";
 else if(answer)lines.push(q.label+": "+answer);}
 }
 }
 if(Object.keys(fields).length)return {ok:false,status:400,error:"Check the additional inquiry questions.",fields};
 return {ok:true,notes:lines.length?"Additional inquiry preferences:\n"+lines.join("\n"):""};
}
module.exports={inquiryFormServices,parseInquiryForms,validateInquiryAnswers};
