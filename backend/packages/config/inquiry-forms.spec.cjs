"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {parseInquiryForms,validateInquiryAnswers}=require("./inquiry-forms.cjs");
const {parseContent}=require("./website-content.cjs");
const form=()=>({service:"umrah",title:"Room preferences",questions:[{id:"q-room",kind:"select",label:"Room arrangement",required:true,options:["Twin","Triple"]},{id:"q-note",kind:"text",label:"Preferred arrangement",required:false},{id:"q-contact",kind:"checkbox",label:"Please contact me",required:true}]});
const content=()=>({schemaVersion:1,category:"page",title:"Synthetic settings",summary:"",body:"",eyebrow:"",image:"",imageAlt:"",actionLabel:"",actionHref:"",sections:[],settings:{companyName:"Synthetic",tagline:"",email:"",phones:[],address:"",whatsapp:"",logo:"",logoAlt:"",nav:[],social:[],announcement:"",seoTitle:"",seoDescription:""}});
test("inquiry definitions reuse settings without changing legacy content, with bounded plain data",()=>{
 const old=content();assert.deepEqual(parseContent(old),old);assert.deepEqual(validateInquiryAnswers(undefined,{}),{ok:true,notes:""});
 const forms=parseInquiryForms([form()]);const before=JSON.stringify(forms);assert.deepEqual(parseContent({...old,settings:{...old.settings,inquiryForms:forms}}).settings.inquiryForms,forms);
 assert.equal(JSON.stringify(forms),before);
 const sorted=(value)=>Array.isArray(value)?value.map(sorted):value&&typeof value==="object"?Object.fromEntries(Object.keys(value).sort().map(k=>[k,sorted(value[k])])):value;
 assert.equal(JSON.stringify(parseInquiryForms(sorted(forms))),before);
 for(const service of ["umrah","visa","tour","transport"])assert.equal(parseInquiryForms([{...form(),service}])[0].service,service);
 const bad=[null,{},[...Array(5)].map(()=>form()),[form(),form()],[{...form(),service:"__proto__"}],[{...form(),execute:"sql"}],[{...form(),title:"<script>"}],[{...form(),questions:[{...form().questions[0],options:["Twin","Twin"]}]}],[{...form(),questions:[{...form().questions[0],options:Array(9).fill("Twin") }]}],[{...form(),questions:[{...form().questions[0],id:"phone"}]}],[{...form(),questions:[{...form().questions[0],required:"false"}]}],[{...form(),questions:[{...form().questions[1],kind:"file"}]}],[{...form(),questions:[{...form().questions[1],validation:".*"}]}]];
 for(const value of bad)assert.throws(()=>parseInquiryForms(value));
});
test("only the current published definition and allowlisted answers produce authoritative notes",()=>{
 const f=parseInquiryForms([form()])[0];const body={formDefinition:JSON.stringify(f),answers:{"q-room":"Twin","q-note":"Near lift","q-contact":true}};
 assert.deepEqual(validateInquiryAnswers(f,body),{ok:true,notes:"Additional inquiry preferences:\nRoom arrangement: Twin\nPreferred arrangement: Near lift\nPlease contact me: Yes"});
 assert.equal(validateInquiryAnswers(f,{...body,formDefinition:JSON.stringify({...f,title:"Old"})}).status,409);
 assert.equal(validateInquiryAnswers(f,{answers:body.answers}).status,409);
 for(const answers of [{},[],{"q-room":"Forged","q-contact":true},{...body.answers,admin:true},{...body.answers,"q-contact":"true"},{...body.answers,"q-note":"x".repeat(121)},{...body.answers,"q-note":"line\nbreak"},{...body.answers,"q-contact":false}])assert.equal(validateInquiryAnswers(f,{...body,answers}).ok,false);
 assert.equal(validateInquiryAnswers(undefined,{answers:{"q-room":"Twin"}}).ok,false);
 const optional={...f,questions:f.questions.map(q=>({...q,required:false}))};assert.deepEqual(validateInquiryAnswers(optional,{formDefinition:JSON.stringify(optional)}),{ok:true,notes:""});
 const maximum={...f,questions:Array.from({length:4},(_,i)=>({id:"q-"+i,kind:"text",label:"L".repeat(60),required:true}))};
 assert.ok(validateInquiryAnswers(maximum,{formDefinition:JSON.stringify(maximum),answers:Object.fromEntries(maximum.questions.map(q=>[q.id,"A".repeat(120)]))}).notes.length<800);
});

test("typed preference answers enforce decimal strings and real calendar dates without monetary coercion",()=>{
 for(const [kind,valid,invalid] of [["number",["0","-12.34","999999999.99"],["1e3","NaN","Infinity","01","1.234","1000000000","1,000",12]],["date",["2000-02-29","2035-01-02"],["1900-02-29","2035-02-30","2035-13-01","2035-1-2","0000-01-01","2200-01-01",true]]]){
 const f=parseInquiryForms([{service:"umrah",title:"Preferences",questions:[{id:"q-typed",kind,label:"Preference",required:true}]}])[0];
 for(const value of valid)assert.equal(validateInquiryAnswers(f,{formDefinition:JSON.stringify(f),answers:{"q-typed":value}}).notes,"Additional inquiry preferences:\nPreference: "+value);
 for(const value of invalid)assert.equal(validateInquiryAnswers(f,{formDefinition:JSON.stringify(f),answers:{"q-typed":value}}).ok,false);
 assert.equal(validateInquiryAnswers(f,{formDefinition:JSON.stringify(f),answers:{"q-typed":""}}).ok,false);
 const optional={...f,questions:f.questions.map(q=>({...q,required:false}))};assert.deepEqual(validateInquiryAnswers(optional,{formDefinition:JSON.stringify(optional)}),{ok:true,notes:""});
 }
});
