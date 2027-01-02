"use strict";
const inquiryFormServices = ["umrah", "visa", "tour", "transport"];
function object(value,keys){if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))throw new Error("Invalid inquiry form configuration");return value;}
function text(value,max){if(typeof value!=="string"||!value.trim()||value.length>max||/[\u0000-\u001f<>]/.test(value))throw new Error("Use short plain-text inquiry labels");return value.trim();}
function decimal(value){return typeof value==="string"&&/^-?(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(value);}
function calendar(value){return typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+"T00:00:00Z"))&&new Date(value+"T00:00:00Z").toISOString().slice(0,10)===value&&value>="1900-01-01"&&value<="2199-12-31";}
function scaled(value){const negative=value.startsWith("-");const [whole,fraction=""]=value.replace(/^-/ ,"").split(".");return BigInt(whole)*BigInt(negative?-100:100)+BigInt(fraction.padEnd(2,"0"))*BigInt(negative?-1:1);}
function inquiryQuestionVisible(question,answers){return !question.showWhen||(answers?.[question.showWhen.questionId]??(typeof question.showWhen.equals==="boolean"?false:""))===question.showWhen.equals;}
function parseInquiryForms(value){
 if(!Array.isArray(value)||value.length>4)throw new Error("Configure up to four service inquiry forms");
 const services=new Set();
 return value.map(raw=>{
 const f=object(raw,["service","title","questions"]);
 if(!inquiryFormServices.includes(f.service)||services.has(f.service)||!Array.isArray(f.questions)||f.questions.length>4)throw new Error("Invalid or duplicate inquiry service");
 services.add(f.service);return {service:f.service,title:text(f.title,80),questions:parseQuestions(f.questions,4)};
 });
}
function parseQuestions(questions,limit=16){
 if(!Array.isArray(questions)||questions.length>limit)throw new Error("Too many custom fields");
 const ids=new Set(),previous=[];return questions.map(rawQuestion=>{
 const q=object(rawQuestion,["id","kind","label","required","options","minimum","maximum","maxLength","showWhen"]);
 if(typeof q.id!=="string"||!/^q-[a-z0-9-]{1,32}$/.test(q.id)||ids.has(q.id)||!["text","select","checkbox","number","date"].includes(q.kind)||typeof q.required!=="boolean")throw new Error("Invalid inquiry question");
 ids.add(q.id);const result={id:q.id,kind:q.kind,label:text(q.label,60),required:q.required};
 if(q.kind==="select"){
 if(!Array.isArray(q.options)||q.options.length<1||q.options.length>8)throw new Error("Choose one to eight inquiry options");
 result.options=q.options.map(v=>text(v,60));if(new Set(result.options).size!==result.options.length)throw new Error("Inquiry options must be unique");
 }else if(q.options!==undefined)throw new Error("Only dropdown questions accept options");
 if(q.maxLength!==undefined){if(q.kind!=="text"||!Number.isInteger(q.maxLength)||q.maxLength<1||q.maxLength>120)throw new Error("Text length must be from 1 to 120");result.maxLength=q.maxLength;}
 for(const key of ["minimum","maximum"]){if(q[key]!==undefined){if(!(q.kind==="number"?decimal(q[key]):q.kind==="date"?calendar(q[key]):false))throw new Error("Bounds require valid decimal or calendar strings");result[key]=q[key];}}
 if(result.minimum!==undefined&&result.maximum!==undefined&&(q.kind==="number"?scaled(result.minimum)>scaled(result.maximum):result.minimum>result.maximum))throw new Error("Minimum exceeds maximum");
 if(q.showWhen!==undefined){const condition=object(q.showWhen,["questionId","equals"]),parent=previous.find(item=>item.id===condition.questionId&&!item.showWhen);if(!parent||!(parent.kind==="select"?parent.options.includes(condition.equals):parent.kind==="checkbox"&&typeof condition.equals==="boolean"))throw new Error("Conditions must use an earlier unconditional dropdown or checkbox");result.showWhen={questionId:parent.id,equals:condition.equals};}
 previous.push(result);return result;
 });
}

/** Current published definition is authoritative; browser definitions are only stale-form proofs. */
function validateInquiryAnswers(form,body){
 const definition=JSON.stringify(form??null);
 const proof=body?.formDefinition;
 if((proof??"null")!==definition)return {ok:false,status:409,error:"This inquiry form changed. Refresh the page and review your answers before submitting."};
 return validateQuestionAnswers(form?.questions??[],body?.answers??{});
}
function validateQuestionAnswers(questions,answers){
 if(!answers||typeof answers!=="object"||Array.isArray(answers)||Object.keys(answers).some(id=>!questions.some(q=>q.id===id)))return {ok:false,status:400,error:"Unexpected inquiry answer."};
 const fields={};const lines=[];
 for(const q of questions){
 const value=answers[q.id];const key="question-"+q.id;
 if(!inquiryQuestionVisible(q,answers)){if(value!==undefined&&value!==""&&value!==false)fields[key]="This question is hidden for the selected answers.";continue;}
 if(q.kind==="checkbox"){
 if(value!==undefined&&typeof value!=="boolean")fields[key]="Choose a valid checkbox value.";
 else if(q.required&&value!==true)fields[key]="This selection is required.";
 else if(value===true)lines.push(q.label+": Yes");
 }else{
 if(value!==undefined&&(typeof value!=="string"||value.length>120||/[\u0000-\u001f]/.test(value)))fields[key]="Use up to 120 characters on one line.";
 else {const answer=(value??"").trim();if(q.required&&!answer)fields[key]="Answer this question.";
 else if(answer&&q.kind==="number"&&!/^-?(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(answer))fields[key]="Use a decimal number with up to nine whole digits and two decimal places.";
 else if(answer&&q.kind==="date"&&(!/^\d{4}-\d{2}-\d{2}$/.test(answer)||!Number.isFinite(Date.parse(answer+"T00:00:00Z"))||new Date(answer+"T00:00:00Z").toISOString().slice(0,10)!==answer||answer<"1900-01-01"||answer>"2199-12-31"))fields[key]="Use a valid calendar date from 1900 to 2199.";
 else if(answer&&q.kind==="text"&&q.maxLength!==undefined&&answer.length>q.maxLength)fields[key]="Use up to "+q.maxLength+" characters.";
 else if(answer&&["number","date"].includes(q.kind)&&((q.minimum!==undefined&&(q.kind==="number"?scaled(answer)<scaled(q.minimum):answer<q.minimum))||(q.maximum!==undefined&&(q.kind==="number"?scaled(answer)>scaled(q.maximum):answer>q.maximum))))fields[key]="Use a value within the configured minimum and maximum.";
 else if(answer&&q.kind==="select"&&!q.options.includes(answer))fields[key]="Choose one of the listed options.";
 else if(answer)lines.push(q.label+": "+answer);}
 }
 }
 if(Object.keys(fields).length)return {ok:false,status:400,error:"Check the additional inquiry questions.",fields};
 return {ok:true,notes:lines.length?"Additional inquiry preferences:\n"+lines.join("\n"):""};
}
/** Reorder existing questions without changing IDs, values or complex-field metadata. */
function moveInquiryQuestion(questions,from,to){
 if(!Array.isArray(questions)||questions.length>16||!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<0||from>=questions.length||to>=questions.length)throw new Error("Choose existing questions");
 const next=[...questions];next.splice(to,0,next.splice(from,1)[0]);const ids=new Set();
 for(const q of next){if(!q||typeof q.id!=="string"||ids.has(q.id))throw new Error("Choose distinct existing questions");if(q.showWhen&&!ids.has(q.showWhen.questionId))throw new Error("A conditional question must stay after its controlling question");ids.add(q.id);}return next;
}
module.exports={moveInquiryQuestion,parseQuestions,validateQuestionAnswers,inquiryQuestionVisible,inquiryFormServices,parseInquiryForms,validateInquiryAnswers};
