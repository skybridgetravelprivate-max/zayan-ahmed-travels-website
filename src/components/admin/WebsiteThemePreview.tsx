"use client";
import {ServiceInquiryForm} from "@/components/forms/ServiceInquiryForm";
import {Header} from "@/components/layout/Header";
import {Footer} from "@/components/layout/Footer";
import {WebsiteView} from "@/components/website/WebsiteView";
import {WebsiteThemeSurface} from "@/components/website/WebsiteThemeSurface";
import {defaultHomepage} from "@/config/website";
import {websiteImageUrl,type WebsiteSettings} from "@/lib/website-content";
import {workspaceThemeStyle} from "../../../backend/packages/config/website-theme.cjs";
import type {CSSProperties} from "react";
/** Uses the real renderer and approved tokens; no draft is published by previewing. */
export function WebsiteThemePreview({settings}:{settings:WebsiteSettings}){
  const privateSettings={...settings,logo:websiteImageUrl(settings.logo,true)};
  return <><WebsiteThemeSurface theme={settings.theme}><Header settings={privateSettings}/><WebsiteView content={defaultHomepage} home settings={privateSettings}/><Footer settings={privateSettings}/></WebsiteThemeSurface>
    {settings.inquiryForms?.map(form=><section key={form.service} className="bg-zayan-blue p-6 text-white"><h2>{form.service} inquiry preview</h2><ServiceInquiryForm type={form.service} submitLabel="Preview only" formOverride={form} preview/></section>)}
    <section aria-label="CRM accent preview" className="space-y-3 p-4"><h2>CRM accents · preview samples</h2>{[false,true].map(dark=><div key={String(dark)} data-workspace-accent={settings.theme?.workspaceAccent} style={{...workspaceThemeStyle(settings.theme,dark),background:dark?"#1f2937":"#ffffff",color:dark?"#f1f5f9":"#495057"} as CSSProperties} className="rounded border p-4"><p>{dark?"Dark":"Light"} workspace</p><span style={{color:dark?"var(--crm-link,#a9d4ff)":"var(--crm-link,#174c7e)"}}>Example report link</span><span className="ml-4 inline-block rounded px-4 py-2" style={{background:"var(--workspace-action,#525ce5)",color:"#ffffff"}}>Example action</span></div>)}</section></>;
}
