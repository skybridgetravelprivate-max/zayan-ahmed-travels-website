"use strict";
const palettes={
  classic:{primary:"#0B3D6E",deep:"#082746",accent:"#a84408",cta:"#E86A17",hover:"#ffab58",ctaText:"#082746",hero:"#f0f8ff",crm:"#174c7e",dark:"#a9d4ff"},
  ocean:{primary:"#075985",deep:"#0c4a6e",accent:"#0f766e",cta:"#a5f3fc",hover:"#67e8f9",ctaText:"#164e63",hero:"#ecfeff",crm:"#075985",dark:"#67e8f9"},
  forest:{primary:"#14532d",deep:"#052e16",accent:"#166534",cta:"#bbf7d0",hover:"#86efac",ctaText:"#14532d",hero:"#f0fdf4",crm:"#166534",dark:"#86efac"},
};
const fonts={brand:"var(--font-jakarta, system-ui), sans-serif",system:'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',serif:'Georgia, "Times New Roman", serif'};
const textSizes={standard:"1rem",large:"1.125rem"};
const shadows={none:"none",soft:"0 8px 25px #0b203a08",raised:"0 12px 30px #0b203a20"};
function parseWebsiteTheme(value){
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>!["palette","corners","spacing","workspaceAccent","fontFamily","textSize","cardShadow"].includes(k)))throw new Error("Invalid website theme");
  if(typeof value.palette!=="string"||!Object.hasOwn(palettes,value.palette)||!["soft","square"].includes(value.corners)||!["comfortable","compact"].includes(value.spacing)||!["classic","ocean","forest"].includes(value.workspaceAccent))throw new Error("Invalid website theme choice");
  const optional={};for(const [key,choices] of [["fontFamily",fonts],["textSize",textSizes],["cardShadow",shadows]])if(value[key]!==undefined){if(typeof value[key]!=="string"||!Object.hasOwn(choices,value[key]))throw new Error("Choose an approved public typography or shadow style");optional[key]=value[key];}
  return {palette:value.palette,corners:value.corners,spacing:value.spacing,workspaceAccent:value.workspaceAccent,...optional};
}
function websiteThemeStyle(value){
  if(value===undefined)return {};
  const t=parseWebsiteTheme(value),p=palettes[t.palette];
  return {"--color-zayan-blue":p.primary,"--color-zayan-blue-dark":p.deep,"--color-zayan-orange":p.accent,"--color-zayan-orange-dark":p.deep,"--website-cta-bg":p.cta,"--website-cta-text":p.ctaText,"--website-cta-hover":p.hover,"--website-hero-bg":p.deep,"--website-radius":t.corners==="soft"?"12px":"4px","--website-section-space":t.spacing==="comfortable"?"2.5rem":"1.5rem",...(t.fontFamily?{"--website-font-family":fonts[t.fontFamily]}:{}),...(t.textSize?{"--website-copy-size":textSizes[t.textSize]}:{}),...(t.cardShadow?{"--website-card-shadow":shadows[t.cardShadow]}:{})};
}
function workspaceThemeStyle(value,dark=false){
  if(value===undefined)return {};
  const t=parseWebsiteTheme(value);if(t.workspaceAccent==="classic")return {};
  const p=palettes[t.workspaceAccent],ink=dark?p.dark:p.primary;
  return {"--crm-link":ink,"--crm-focus":ink,"--color-zayan-blue":ink,"--workspace-brand":ink,"--workspace-accent":ink,"--workspace-action":p.crm};
}
module.exports={parseWebsiteTheme,websiteThemeStyle,workspaceThemeStyle};
