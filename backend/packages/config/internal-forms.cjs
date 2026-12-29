"use strict";
const {parseQuestions,validateQuestionAnswers,inquiryQuestionVisible}=require("./inquiry-forms.cjs");
const internalFormSlug="internal-forms",internalFormResources=["leads","customers"];
function parseInternalForms(value){
 if(!Array.isArray(value)||value.length>2)throw new Error("Choose lead and customer custom forms");const resources=new Set();
 return value.map(raw=>{if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).some(k=>!["resource","title","fields"].includes(k))||!internalFormResources.includes(raw.resource)||resources.has(raw.resource)||typeof raw.title!=="string"||!raw.title.trim()||raw.title.length>80||/[\u0000-\u001f<>]/.test(raw.title)||!Array.isArray(raw.fields))throw new Error("Invalid internal form");resources.add(raw.resource);
 const questions=parseQuestions(raw.fields.map(field=>{if(!field||typeof field!=="object"||Array.isArray(field))throw new Error("Invalid field");const {adminOnly,...question}=field;if(adminOnly!==undefined&&typeof adminOnly!=="boolean")throw new Error("Invalid field access");return question;}),16);
 const fields=questions.map((q,i)=>({...q,...(raw.fields[i].adminOnly?{adminOnly:true}:{})}));
 for(const q of fields)if(q.showWhen&&!q.adminOnly&&fields.find(f=>f.id===q.showWhen.questionId)?.adminOnly)throw new Error("A staff field cannot depend on an administrator-only field");
 return {resource:raw.resource,title:raw.title.trim(),fields};});
}
function visibleInternalFields(form,isAdmin){return form.fields.filter(f=>!f.adminOnly||isAdmin);}
function validateInternalValues(fields,values){const checked=validateQuestionAnswers(fields,values);if(!checked.ok)return checked;const clean={};for(const field of fields){if(!inquiryQuestionVisible(field,values))continue;const value=values[field.id];if(field.kind==="checkbox"){if(value===true||value===false)clean[field.id]=value;}else if(typeof value==="string"&&value.trim())clean[field.id]=value.trim();}return {ok:true,values:clean};}
module.exports={internalFormSlug,internalFormResources,parseInternalForms,visibleInternalFields,validateInternalValues};
