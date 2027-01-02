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

test("conditional fields use earlier authoritative selectors, reject forged hidden answers and enforce exact bounds",()=>{
 const raw={service:"umrah",title:"Conditional preferences",questions:[{id:"q-parent",kind:"select",label:"Room",required:true,options:["Twin","Triple"]},{id:"q-count",kind:"number",label:"Quantity",required:true,minimum:"0.10",maximum:"999999999.99",showWhen:{questionId:"q-parent",equals:"Twin"}},{id:"q-date",kind:"date",label:"Preferred date",required:false,minimum:"2035-01-02",maximum:"2035-12-31"},{id:"q-text",kind:"text",label:"Note",required:false,maxLength:3}]};
 const f=parseInquiryForms([raw])[0],check=answers=>validateInquiryAnswers(f,{formDefinition:JSON.stringify(f),answers});
 assert.equal(check({"q-parent":"Twin","q-count":"0.10","q-date":"2035-01-02","q-text":"abc"}).ok,true);
 assert.equal(check({"q-parent":"Twin","q-count":"999999999.99","q-date":"2035-12-31"}).ok,true);
 for(const answers of [{"q-parent":"Twin"},{"q-parent":"Twin","q-count":"0.09"},{"q-parent":"Twin","q-count":"1e3"},{"q-parent":"Triple","q-count":"10"},{"q-parent":"Twin","q-count":"1","q-date":"2035-01-01"},{"q-parent":"Twin","q-count":"1","q-date":"2036-01-01"},{"q-parent":"Twin","q-count":"1","q-text":"abcd"}])assert.equal(check(answers).ok,false);
 assert.deepEqual(check({"q-parent":"Triple"}),{ok:true,notes:"Additional inquiry preferences:\nRoom: Triple"});
 for(const patch of [{minimum:"3",maximum:"2"},{minimum:1},{maxLength:3},{showWhen:{questionId:"q-date",equals:"yes"}},{showWhen:{questionId:"q-parent",equals:"Forged"}},{showWhen:{questionId:"q-count",equals:"1"}},{showWhen:{questionId:"q-parent",equals:"Twin",execute:"sql"}}])assert.throws(()=>parseInquiryForms([{...raw,questions:[raw.questions[0],{...raw.questions[1],...patch}]}]));
 const {inquiryQuestionVisible}=require("./inquiry-forms.cjs");assert.equal(inquiryQuestionVisible({showWhen:{questionId:"q-check",equals:false}},{}),true);
 const negative=parseInquiryForms([{service:"visa",title:"Signed",questions:[{id:"q-n",kind:"number",label:"Offset",required:true,minimum:"-10.20",maximum:"-0.10"}]}])[0];
 for(const [value,ok] of [["-10.20",true],["-0.10",true],["-10.21",false],["0",false]])assert.equal(validateInquiryAnswers(negative,{formDefinition:JSON.stringify(negative),answers:{"q-n":value}}).ok,ok);
});

test("question ordering preserves complete definitions and rejects every forward dependency move",()=>{
 const {moveInquiryQuestion,parseQuestions}=require("./inquiry-forms.cjs"),questions=[{id:"q-parent",kind:"select",label:"Room",required:true,options:["Twin","Triple"]},{id:"q-dependent",kind:"text",label:"Detail",required:true,maxLength:12,showWhen:{questionId:"q-parent",equals:"Twin"}},{id:"q-check",kind:"checkbox",label:"Contact",required:false},{id:"q-note",kind:"text",label:"Note",required:false}],snapshot=JSON.stringify(questions);
 for(let from=0;from<4;from++)for(let to=0;to<4;to++){const ids=questions.map(q=>q.id);ids.splice(to,0,ids.splice(from,1)[0]);if(ids.indexOf("q-parent")>ids.indexOf("q-dependent")){assert.throws(()=>moveInquiryQuestion(questions,from,to),/controlling/);}else{const result=moveInquiryQuestion(questions,from,to);assert.deepEqual(result.map(q=>q.id),ids);assert.deepEqual(parseQuestions(result),result);assert.notEqual(result,questions);for(const q of result)assert.equal(q,questions.find(original=>original.id===q.id));}assert.equal(JSON.stringify(questions),snapshot);}
 for(const [from,to] of [[-1,0],[0,4],[0.5,1],[0,NaN],[Infinity,0]])assert.throws(()=>moveInquiryQuestion(questions,from,to));
 for(const q of [[],null,Array(17).fill(questions[0]),[questions[0],questions[0]],[{...questions[1],showWhen:{questionId:"missing",equals:"Twin"}}]])assert.throws(()=>moveInquiryQuestion(q,0,0));
 const reversed=moveInquiryQuestion(questions,3,0);assert.deepEqual(moveInquiryQuestion(reversed,0,3),questions);const form={service:"umrah",title:"Synthetic",questions:reversed},answers={"q-parent":"Twin","q-dependent":"Detail","q-check":true,"q-note":"Saved note"};assert.equal(validateInquiryAnswers(form,{formDefinition:JSON.stringify(form),answers}).ok,true);assert.equal(validateInquiryAnswers(form,{formDefinition:JSON.stringify({...form,questions}),answers}).status,409);assert.equal(validateInquiryAnswers(form,{formDefinition:JSON.stringify(form),answers:{...answers,"q-parent":"Triple"}}).ok,false);
});
test("question ordering retains internal step, role, file and nested repeating metadata",()=>{
 const {moveInquiryQuestion}=require("./inquiry-forms.cjs"),{parseInternalForms,validateInternalValues}=require("./internal-forms.cjs"),fields=[{id:"q-name",kind:"text",label:"Name",required:true},{id:"q-rows",kind:"repeater",label:"Rows",required:false,step:"s-extra",maxRows:2,fields:[{id:"q-first",kind:"text",label:"First",required:false},{id:"q-last",kind:"text",label:"Last",required:false}]},{id:"q-file",kind:"file",label:"File",required:false,adminOnly:true,step:"s-extra"}],before=JSON.stringify(fields),ordered=moveInquiryQuestion(fields,2,0).map(f=>f.kind==="repeater"?{...f,fields:moveInquiryQuestion(f.fields,1,0)}:f),form={resource:"leads",title:"Synthetic",steps:[{id:"s-main",title:"Main"},{id:"s-extra",title:"Extra"}],fields:ordered},values={"q-name":"Saved","q-file":"file-id","q-rows":[{"q-first":"A","q-last":"B"}]};assert.deepEqual(parseInternalForms([form])[0],form);assert.deepEqual(validateInternalValues(ordered,values),{ok:true,values});assert.equal(JSON.stringify(fields),before);assert.equal(ordered[0],fields[2]);assert.deepEqual(ordered[2].fields.map(f=>f.id),["q-last","q-first"]);
});
