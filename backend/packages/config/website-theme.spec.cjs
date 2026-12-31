"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {parseWebsiteTheme,websiteThemeStyle,workspaceThemeStyle}=require("./website-theme.cjs");
const {parseContent}=require("./website-content.cjs");
const theme=()=>({palette:"classic",corners:"soft",spacing:"comfortable",workspaceAccent:"classic"});
const content=()=>({schemaVersion:1,category:"page",title:"Synthetic settings",summary:"",body:"",eyebrow:"",image:"",imageAlt:"",actionLabel:"",actionHref:"",sections:[],settings:{companyName:"Synthetic",tagline:"",email:"",phones:[],address:"",whatsapp:"",logo:"",logoAlt:"",nav:[],social:[],announcement:"",seoTitle:"",seoDescription:""}});
test("optional public typography and shadow presets preserve legacy output and CRM styling",()=>{
 const old=theme(),baseline=websiteThemeStyle(old);assert.equal(Object.hasOwn(baseline,"--website-font-family"),false);assert.equal(Object.hasOwn(baseline,"--website-copy-size"),false);assert.equal(Object.hasOwn(baseline,"--website-card-shadow"),false);
 for(const fontFamily of ["brand","system","serif"])for(const textSize of ["standard","large"])for(const cardShadow of ["none","soft","raised"]){const t={...old,fontFamily,textSize,cardShadow},source={...content(),settings:{...content().settings,theme:t}},before=JSON.stringify(source),s=websiteThemeStyle(t);assert.deepEqual(parseContent(JSON.parse(before)),source);assert.equal(JSON.stringify(source),before);assert.ok(s["--website-font-family"]);assert.equal(s["--website-copy-size"],textSize==="large"?"1.125rem":"1rem");assert.equal(s["--website-card-shadow"]==="none",cardShadow==="none");for(const dark of [false,true])assert.deepEqual(workspaceThemeStyle(t,dark),workspaceThemeStyle(old,dark));}
 for(const key of ["fontFamily","textSize","cardShadow"])for(const bad of [null,[],{},"__proto__","constructor","url(https://example.test/font)","999px","inherit",0])assert.throws(()=>parseWebsiteTheme({...old,[key]:bad}));
 const reset=parseWebsiteTheme({...old,fontFamily:undefined,textSize:undefined,cardShadow:undefined});assert.deepEqual(reset,old);assert.deepEqual(websiteThemeStyle(reset),baseline);
});
test("legacy settings retain exact shape, theme choices round-trip and styles never mutate input",()=>{
 const old=content();assert.deepEqual(parseContent(old),old);assert.deepEqual(websiteThemeStyle(),{});assert.deepEqual(workspaceThemeStyle(),{});
 for(const palette of ["classic","ocean","forest"])for(const corners of ["soft","square"])for(const spacing of ["comfortable","compact"])for(const workspaceAccent of ["classic","ocean","forest"]){const t={palette,corners,spacing,workspaceAccent};const p={...content(),settings:{...content().settings,theme:t}},before=JSON.stringify(p);assert.deepEqual(parseContent(JSON.parse(before)),p);websiteThemeStyle(t);workspaceThemeStyle(t,true);assert.equal(JSON.stringify(p),before);}
});
test("theme validation rejects arbitrary CSS, URLs, nested payloads and malformed choices",()=>{
 for(const bad of [null,[],{}, {...theme(),palette:["classic"]},{...theme(),palette:"__proto__"},{...theme(),palette:"url(https://example.test)"},{...theme(),corners:"999px"},{...theme(),spacing:"inherit"},{...theme(),workspaceAccent:"red"},{...theme(),css:"body{display:none}"},{...theme(),script:"alert(1)"}]){assert.throws(()=>parseWebsiteTheme(bad));assert.throws(()=>parseContent({...content(),settings:{...content().settings,theme:bad}}));}
});
function luminance(hex){const values=hex.slice(1).match(/../g).map(s=>parseInt(s,16)/255).map(n=>n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4);return values[0]*0.2126+values[1]*0.7152+values[2]*0.0722;}
function contrast(a,b){const x=luminance(a),y=luminance(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);}
test("all selectable public/CRM palettes meet normal-text contrast without changing financial colours",()=>{
 for(const palette of ["classic","ocean","forest"]){const t={...theme(),palette,workspaceAccent:palette},s=websiteThemeStyle(t);assert.ok(contrast(s["--color-zayan-blue"],"#ffffff")>=4.5);assert.ok(contrast(s["--color-zayan-orange"],"#ffffff")>=4.5);assert.ok(contrast(s["--website-cta-bg"],s["--website-cta-text"])>=4.5,palette+" CTA");assert.ok(contrast(s["--website-cta-hover"],s["--website-cta-text"])>=4.5);assert.ok(contrast(s["--website-hero-bg"],"#ffffff")>=4.5);assert.ok(contrast(s["--website-hero-bg"],s["--website-cta-bg"])>=4.5);for(const dark of [false,true]){const w=workspaceThemeStyle(t,dark);assert.ok(!("--crm-alert" in w)&&!("--crm-primary" in w));if(palette!=="classic"){assert.ok(contrast(w["--crm-link"],dark?"#1f2937":"#ffffff")>=4.5);assert.ok(contrast(w["--workspace-action"],"#ffffff")>=4.5);}}}
});
