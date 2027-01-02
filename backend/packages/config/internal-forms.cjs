"use strict";
const {parseQuestions,validateQuestionAnswers,inquiryQuestionVisible}=require("./inquiry-forms.cjs");
const internalFormSlug="internal-forms",internalFormResources=["leads","customers","suppliers"],internalFileMimes=["application/pdf","image/jpeg","image/png"];
const plain=(v,max)=>typeof v==="string"&&v.trim()&&v.length<=max&&!/[\u0000-\u001f<>]/.test(v);
function parseInternalForms(value){
 if(!Array.isArray(value)||value.length>internalFormResources.length)throw new Error("Choose lead, customer and supplier custom forms");const resources=new Set();
 return value.map(raw=>{
 if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).some(k=>!["resource","title","fields","steps"].includes(k))||!internalFormResources.includes(raw.resource)||resources.has(raw.resource)||!plain(raw.title,80)||!Array.isArray(raw.fields))throw new Error("Invalid internal form");resources.add(raw.resource);
 let steps;if(raw.steps!==undefined){if(!Array.isArray(raw.steps)||!raw.steps.length||raw.steps.length>8)throw new Error("Use one to eight form steps");const ids=new Set();steps=raw.steps.map(s=>{if(!s||typeof s!=="object"||Array.isArray(s)||Object.keys(s).some(k=>!["id","title"].includes(k))||typeof s.id!=="string"||!/^s-[a-z0-9-]{1,32}$/.test(s.id)||ids.has(s.id)||!plain(s.title,80))throw new Error("Invalid form step");ids.add(s.id);return {id:s.id,title:s.title.trim()};});}
 const questions=parseQuestions(raw.fields.map(field=>{if(!field||typeof field!=="object"||Array.isArray(field))throw new Error("Invalid field");const {adminOnly,step,fields,maxRows,...q}=field;if(adminOnly!==undefined&&typeof adminOnly!=="boolean")throw new Error("Invalid field access");if(step!==undefined&&(!steps||!steps.some(s=>s.id===step)))throw new Error("Choose a configured step");if(["file","repeater"].includes(q.kind)){if(Object.keys(q).some(k=>q[k]!==undefined&&!["id","kind","label","required","showWhen"].includes(k)))throw new Error("Use approved complex field settings");return {...q,kind:"text"};}if(fields!==undefined||maxRows!==undefined)throw new Error("Only repeaters contain fields");return q;}),16);
 const fields=questions.map((q,i)=>{const rawField=raw.fields[i];let field={...q,...(rawField.adminOnly?{adminOnly:true}:{}),...(rawField.step!==undefined?{step:rawField.step}:{})};if(rawField.kind==="file"){if(rawField.fields!==undefined||rawField.maxRows!==undefined)throw new Error("Files do not contain repeating fields");field.kind="file";}if(rawField.kind==="repeater"){if(!Number.isInteger(rawField.maxRows)||rawField.maxRows<1||rawField.maxRows>10)throw new Error("Repeating groups allow one to ten rows");field={...field,kind:"repeater",maxRows:rawField.maxRows,fields:parseQuestions(rawField.fields,8)};if(!field.fields.length)throw new Error("Add at least one repeating field");}return field;});
 for(const q of fields)if(q.showWhen){const parent=fields.find(f=>f.id===q.showWhen.questionId);if(!q.adminOnly&&parent?.adminOnly)throw new Error("A staff field cannot depend on an administrator-only field");if(steps&&steps.findIndex(s=>s.id===(parent.step??steps[0].id))>steps.findIndex(s=>s.id===(q.step??steps[0].id)))throw new Error("A condition cannot depend on a later step");}
 return {resource:raw.resource,title:raw.title.trim(),fields,...(steps?{steps}:{})};});
}
function visibleInternalFields(form,isAdmin){return form.fields.filter(f=>!f.adminOnly||isAdmin);}
/** Preserve stable field/step bindings; never move a dependent field ahead of its controller. */
function moveInternalFormStep(form,from,to){
 parseInternalForms([form]);const steps=form.steps;if(!steps||!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<0||from>=steps.length||to>=steps.length)throw new Error("Choose existing form steps");if(from===to)return form;
 const order=[...steps];order.splice(to,0,order.splice(from,1)[0]);const fields=order[0].id===steps[0].id?form.fields:form.fields.map(f=>f.step===undefined?{...f,step:steps[0].id}:f),next={...form,steps:order,fields};parseInternalForms([next]);return next;
}
function validateInternalValues(fields,values){
 if(!values||typeof values!=="object"||Array.isArray(values)||Object.keys(values).some(id=>!fields.some(f=>f.id===id)))return {ok:false,status:400,error:"Unexpected custom value"};const clean={};
 const primitives=fields.map(f=>({...f,kind:["file","repeater"].includes(f.kind)?"text":f.kind}));const answers={...values};for(const field of fields)if(["file","repeater"].includes(field.kind))answers[field.id]=values[field.id]===undefined||values[field.id]===""||Array.isArray(values[field.id])&&!values[field.id].length?"":"present";
 const checked=validateQuestionAnswers(primitives,answers);if(!checked.ok)return checked;
 for(const field of fields){const value=values[field.id];if(!inquiryQuestionVisible(field,values)){if(value!==undefined&&value!==""&&value!==false&&!(Array.isArray(value)&&value.length===0))return {ok:false,status:400,error:"A hidden field cannot contain values"};continue;}
 if(field.kind==="file"){if(value!==undefined&&value!==""&&(typeof value!=="string"||!/^[A-Za-z0-9_-]{1,80}$/.test(value)))return {ok:false,status:400,error:"Choose an uploaded file"};if(value)clean[field.id]=value;}
 else if(field.kind==="repeater"){if(value===undefined&&!field.required)continue;if(!Array.isArray(value)||value.length>field.maxRows||(field.required&&!value.length))return {ok:false,status:400,error:"Check the repeating group row count"};const rows=[];for(const row of value){const result=validateInternalValues(field.fields,row);if(!result.ok)return result;rows.push(result.values);}clean[field.id]=rows;}
 else if(field.kind==="checkbox"){if(value===true||value===false)clean[field.id]=value;}else if(typeof value==="string"&&value.trim())clean[field.id]=value.trim();
 }return {ok:true,values:clean};
}
module.exports={internalFormSlug,internalFormResources,internalFileMimes,parseInternalForms,visibleInternalFields,validateInternalValues,moveInternalFormStep};
