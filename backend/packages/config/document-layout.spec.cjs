"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {defaultDocumentLayout,parseDocumentLayout,documentLayoutPalette}=require("./document-layout.cjs");
const {parseContent}=require("./website-content.cjs");
const page=()=>({schemaVersion:1,category:"page",title:"Private layout",summary:"",body:"",eyebrow:"",image:"",imageAlt:"",actionLabel:"",actionHref:"",sections:[]});
test("document layout is optional bounded presentation, never a website, executable template or financial mapping",()=>{
 assert.deepEqual(parseContent(page()),page());
 for(const palette of ["classic","ocean","forest"]){const layout={...defaultDocumentLayout,palette};assert.deepEqual(parseContent({...page(),documentLayout:layout}).documentLayout,layout);assert.match(documentLayoutPalette(layout).header,/^#[0-9a-f]{6}$/);}
 for(const layout of [null,[],{}, {...defaultDocumentLayout,palette:["classic"]},{...defaultDocumentLayout,palette:"__proto__"},{...defaultDocumentLayout,css:"body{}"},{...defaultDocumentLayout,agencySignature:""},{...defaultDocumentLayout,tagline:"<script>"},{...defaultDocumentLayout,footerNote:"x".repeat(161)},{...defaultDocumentLayout,footerNote:"line\nbreak"},{...defaultDocumentLayout,tagline:"اردو"}])assert.throws(()=>parseDocumentLayout(layout));
 for(const extra of [{body:"Private customer data"},{image:"/website-assets/sample.png"},{actionHref:"/contact"},{category:"visa"},{sections:[{}]}])assert.throws(()=>parseContent({...page(),...extra,documentLayout:defaultDocumentLayout}));
});
