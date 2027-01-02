"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {defaultDocumentLayout,parseDocumentLayout,documentLayoutPalette,defaultQuotationTemplate,moveQuotationBlock}=require("./document-layout.cjs");
const {parseContent}=require("./website-content.cjs");
const page=()=>({schemaVersion:1,category:"page",title:"Private layout",summary:"",body:"",eyebrow:"",image:"",imageAlt:"",actionLabel:"",actionHref:"",sections:[]});
test("document layout is optional bounded presentation, never a website, executable template or financial mapping",()=>{
 assert.deepEqual(parseContent(page()),page());
 for(const palette of ["classic","ocean","forest"]){const layout={...defaultDocumentLayout,palette};assert.deepEqual(parseContent({...page(),documentLayout:layout}).documentLayout,layout);assert.match(documentLayoutPalette(layout).header,/^#[0-9a-f]{6}$/);}
 for(const layout of [null,[],{}, {...defaultDocumentLayout,palette:["classic"]},{...defaultDocumentLayout,palette:"__proto__"},{...defaultDocumentLayout,css:"body{}"},{...defaultDocumentLayout,agencySignature:""},{...defaultDocumentLayout,tagline:"<script>"},{...defaultDocumentLayout,footerNote:"x".repeat(161)},{...defaultDocumentLayout,footerNote:"line\nbreak"},{...defaultDocumentLayout,tagline:"اردو"}])assert.throws(()=>parseDocumentLayout(layout));
 for(const extra of [{body:"Private customer data"},{image:"/website-assets/sample.png"},{actionHref:"/contact"},{category:"visa"},{sections:[{}]}])assert.throws(()=>parseContent({...page(),...extra,documentLayout:defaultDocumentLayout}));
});

function permutations(values){return values.length?values.flatMap((value,index)=>permutations(values.filter((_,i)=>i!==index)).map(rest=>[value,...rest])):[[]];}
test("quotation templates keep all protected blocks exactly once and moves never mutate a revision",()=>{
 const legacy={...defaultDocumentLayout};assert.deepEqual(parseDocumentLayout(legacy),legacy);
 for(const order of permutations(defaultQuotationTemplate.order)){const layout={...legacy,quotation:{order,subheading:"Travel proposal"}};assert.deepEqual(parseDocumentLayout(layout),layout);}
 const order=[...defaultQuotationTemplate.order],before=JSON.stringify(order);assert.deepEqual(moveQuotationBlock(order,"items","details"),["items","details","totals","terms"]);assert.equal(JSON.stringify(order),before);assert.equal(moveQuotationBlock(order,"unknown","details"),order);
 for(const quotation of [null,[],{}, {order:["details","items","totals"],subheading:""},{order:["details","items","totals","totals"],subheading:""},{order:["details","items","cost","terms"],subheading:""},{...defaultQuotationTemplate,source:"customers"},{...defaultQuotationTemplate,subheading:"<script>"},{...defaultQuotationTemplate,subheading:"x".repeat(81)}])assert.throws(()=>parseDocumentLayout({...legacy,quotation}));
});

test("invoice and receipt templates have independent mandatory blocks and backward-compatible defaults",()=>{
 const {defaultDocumentLayout,parseDocumentLayout}=require("./document-layout.cjs");
 const base={...defaultDocumentLayout,serviceInvoice:{order:["terms","totals","items","details"],subheading:"Invoice guide"},receipt:{order:["totals","details","terms"],subheading:"Receipt guide"}};
 assert.deepEqual(parseDocumentLayout(base),base);
 for(const key of ["serviceInvoice","receipt"]){
 for(const order of [[],["totals","totals","terms"],["details","totals","terms","arbitrary"],["details","totals"]])assert.throws(()=>parseDocumentLayout({...base,[key]:{order,subheading:""}}));
 assert.throws(()=>parseDocumentLayout({...base,[key]:{...base[key],source:"supplierCost"}}));
 }
 assert.throws(()=>parseDocumentLayout({...base,receipt:{order:["details","items","totals","terms"],subheading:""}}));
});

test("all approved financial document families validate their own mandatory blocks",()=>{const {protectedDocumentFamilies}=require("./document-layout.cjs");for(const [family,order] of Object.entries(protectedDocumentFamilies)){const layout={...defaultDocumentLayout,[family]:{order,subheading:"Protected"}};assert.deepEqual(parseDocumentLayout(layout),layout);assert.throws(()=>parseDocumentLayout({...layout,[family]:{order:order.slice(1),subheading:""}}));}});

test("quotation paper formats are bounded portable presentation and absent legacy settings remain unchanged",()=>{
 const {exportWebsiteDraft,importWebsiteDraft}=require("../../../src/lib/website-draft.cjs");for(const size of ["A4","A5","LETTER"])for(const orientation of ["portrait","landscape"]){const layout={...defaultDocumentLayout,quotationPage:{size,orientation}},content={...page(),documentLayout:layout};assert.deepEqual(parseDocumentLayout(layout),layout);assert.deepEqual(importWebsiteDraft(exportWebsiteDraft(content,"document-layout"),"document-layout"),content);}
 assert.deepEqual(parseDocumentLayout({...defaultDocumentLayout}),defaultDocumentLayout);for(const quotationPage of [null,[],{}, {size:"A3",orientation:"portrait"},{size:"A5",orientation:"auto"},{size:"A5",orientation:"landscape",width:120},{size:"A4"},{size:["A4"],orientation:"portrait"}])assert.throws(()=>parseDocumentLayout({...defaultDocumentLayout,quotationPage}));
});

test("protected families have independent portable paper settings and legacy documents stay unchanged",()=>{const {protectedDocumentFamilies}=require("./document-layout.cjs"),{exportWebsiteDraft,importWebsiteDraft}=require("../../../src/lib/website-draft.cjs");for(const family of Object.keys(protectedDocumentFamilies))for(const size of ["A4","A5","LETTER"])for(const orientation of ["portrait","landscape"]){const layout={...defaultDocumentLayout,documentPages:{[family]:{size,orientation}}},content={...page(),documentLayout:layout};assert.deepEqual(parseDocumentLayout(layout),layout);assert.deepEqual(importWebsiteDraft(exportWebsiteDraft(content,"document-layout"),"document-layout"),content);}for(const documentPages of [null,[],{quotation:{size:"A5",orientation:"portrait"}},{receipt:{size:"A3",orientation:"portrait"}},{receipt:{size:"A5",orientation:"landscape",sql:"select"}},JSON.parse('{"__proto__":{"size":"A5","orientation":"portrait"}}')])assert.throws(()=>parseDocumentLayout({...defaultDocumentLayout,documentPages}));assert.deepEqual(parseDocumentLayout(defaultDocumentLayout),defaultDocumentLayout);});
