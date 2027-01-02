"use client";
import { htmlPatterns } from "@/lib/html-patterns.cjs";
import {draftFileLimit,exportWebsiteDraft,importWebsiteDraft,createDraftHistory,editDraftHistory,moveDraftHistory} from "@/lib/website-draft.cjs";
import {WebsiteLibraryFields} from "./WebsiteLibraryFields";
import {applySection,publicContent,templateName,type WebsiteTemplate} from "../../../backend/packages/config/website-library.cjs";
import {StudioBuilderFields} from "./StudioBuilderFields";
import {defaultStudioBuilders} from "../../../backend/packages/config/studio-builders.cjs";
import {WebsiteMediaTools} from "./WebsiteMediaTools";
import Link from "next/link";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { WebsiteSections } from "@/components/website/WebsiteView";
import {DocumentLayoutFields} from "./DocumentLayoutFields";
import {InternalFormFields} from "./InternalFormFields";
import {defaultDocumentLayout} from "../../../backend/packages/config/document-layout.cjs";
import {InquiryFormConfiguration} from "./InquiryFormConfiguration";
import {WebsiteThemePreview} from "./WebsiteThemePreview";
import { WebsitePreviewFrame } from "./WebsitePreviewFrame";
import {
  categories,
  parseContent,
  moveWebsiteSection,
  moveWebsiteCard,
  type WebsiteContent,
  type WebsiteSection,
} from "@/lib/website-content";
import {
  defaultHomepage,
  defaultWebsiteSettings,
  emptyWebsitePage,
} from "@/config/website";
type PageRow = {
  id: string;
  slug: string;
  title: string;
  version: number;
  publishedVersion: number | null;
  reviewState: string;
  status: string;
  draft: WebsiteContent;
  published?:WebsiteContent|null;
  revisions?: { version: number; action: string; createdAt: string }[];
};
type Media = { id: string; alt: string; documentId: string };
const control =
  "mt-1 w-full min-w-0 rounded-lg border border-line bg-white px-3 py-2 text-sm text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-zayan-blue";
const button =
  "min-h-11 rounded-lg border border-line bg-white px-4 py-2 text-sm font-bold text-zayan-blue disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-zayan-blue";
const api = "/api/v1/website";
async function request(url: string, method = "GET", data?: unknown) {
  const r = await fetch(url, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: data ? { "Content-Type": "application/json" } : {},
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (r.status === 409)
    throw new Error(
      "A newer version exists. Your edits are preserved here. Reload the saved page before continuing.",
    );
  if (r.status === 401) throw new Error("Sign in again to continue.");
  if (r.status === 403)
    throw new Error("Your account cannot perform this action.");
  if (!r.ok)
    throw new Error(
      method === "GET"
        ? "Content could not be loaded."
        : "Save was not confirmed. Reload the saved page before retrying; check required fields and image/link values.",
    );
  return r.json();
}
function Text({
  label,
  value,
  onChange,
  multiline = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  multiline?: boolean;
}) {
  return (
    <label className="block min-w-0 text-sm font-semibold">
      {label}
      {multiline ? (
        <textarea
          className={control}
          rows={4}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          className={control}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </label>
  );
}
export function WebsiteWorkspace({
  canEdit,
  canPublish,
  canDesignDocuments = false,
}: {
  canEdit: boolean;
  canPublish: boolean;
  canDesignDocuments?:boolean;
}) {
  const [pages, setPages] = useState<PageRow[]>([]);
  const [selected, setSelected] = useState<PageRow | null>(null);
  const [draftHistory,setDraftHistory]=useState(()=>createDraftHistory(defaultHomepage));
  const content=draftHistory.present;
  const [slug, setSlug] = useState("home");
  const [templates,setTemplates]=useState<WebsiteTemplate[]>([]);
  const [media, setMedia] = useState<Media[]>([]);
  const [alt, setAlt] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [historyEnd, setHistoryEnd] = useState(false);
  const pending = useRef(false);
  const dragging = useRef<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const refresh = async () => {
    setPages(await request(`${api}/pages`));
    setMedia(await request(`${api}/media`));
  };
  useEffect(() => {
    let active = true;
    Promise.all([request(`${api}/pages`), request(`${api}/media`)])
      .then(([p, m]) => {
        if (active) {
          setPages(p);
          setMedia(m);
        }
      })
      .catch((e) => {
        if (active) setNotice(e.message);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(()=>{if(!canDesignDocuments||!pages.some(p=>p.slug==="studio-library"))return;let active=true;request(api+"/pages/studio-library").then(row=>{const parsed=row.status==="PUBLISHED"&&row.published?parseContent(row.published).library??[]:[];if(active)setTemplates(parsed);}).catch(()=>{if(active)setTemplates([]);});return()=>{active=false;};},[pages,canDesignDocuments]);
  function duplicatePage(){try{const copy=publicContent(parseContent(content));if(dirty&&!window.confirm("Copy the current unsaved configuration into a new page draft? The original page stays unchanged."))return;setSelected(null);setSlug("page-"+crypto.randomUUID().slice(0,8));resetContent(JSON.parse(JSON.stringify(copy)));setDirty(true);setNotice("Independent page draft prepared. Choose its URL and save; no page has been published.");}catch(e){setNotice(e instanceof Error?e.message:"Page copy unavailable");}}
  async function copyToLibrary(sectionId?:string){if(!canDesignDocuments||!canEdit)return;await run(async()=>{const source=publicContent(parseContent(content)),section=sectionId?source.sections.find(s=>s.id===sectionId):null;if(sectionId&&!section)throw Error("Choose an existing section");const snapshot=section?{...emptyWebsitePage(section.title),sections:[section]}:source;if(!window.confirm("Copy this configuration to a private library draft and switch editors? The original page is not saved or changed."))return;const row=pages.some(p=>p.slug==="studio-library")?await request(api+"/pages/studio-library"):null;const library=row?parseContent(row.draft):{...emptyWebsitePage("Reusable website templates"),library:[]};const next=parseContent({...library,library:[...(library.library??[]),{id:"t-"+crypto.randomUUID().slice(0,8),name:templateName(section?section.title:source.title),kind:section?"section":"page",content:snapshot}]});setSelected(row);setSlug("studio-library");resetContent(next);setDirty(true);setNotice("Template added to local library draft. Save, review and publish before applying it.");});}
  async function applyTemplate(id:string,kind:"page"|"section"){if(!id)return;await run(async()=>{const row=await request(api+"/pages/studio-library");const template=row.status==="PUBLISHED"&&row.published?parseContent(row.published).library?.find(t=>t.id===id&&t.kind===kind):null;if(!template)throw Error("Template is not currently published. Reload the library.");if(kind==="page"){if(dirty&&!window.confirm("Replace the current local draft with an independent template copy? Saved pages stay unchanged."))return;setSelected(null);setSlug("page-"+crypto.randomUUID().slice(0,8));resetContent(JSON.parse(JSON.stringify(template.content)));setDirty(true);}else edit(applySection(content,template,"section-"+crypto.randomUUID().slice(0,8)));setNotice("Published template copied into the local draft only. Review its content, links and media before saving.");});}
  function resetContent(next:WebsiteContent){setDraftHistory(createDraftHistory(next));}
  function edit(next:WebsiteContent){setDraftHistory(history=>editDraftHistory(history,next));setDirty(true);}
  function moveDraft(direction:"undo"|"redo"){if(busy||!canEdit)return;const next=moveDraftHistory(draftHistory,direction);if(next===draftHistory)return;setDraftHistory(next);setDirty(true);setNotice("Local draft "+direction+" completed. Saved and published content is unchanged.");}
  function exportDraft(){try{const json=exportWebsiteDraft(content,slug),url=URL.createObjectURL(new Blob([json],{type:"application/json"}));const link=document.createElement("a");link.href=url;link.download="zat-studio-"+slug+"-draft.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);setNotice("Draft JSON exported. It contains configuration only, not CRM records or stored files.");}catch(error){setNotice(error instanceof Error?error.message:"Draft export failed");}}
  async function importDraft(file:File){if(busy||!canEdit)return;await run(async()=>{if(file.size>draftFileLimit)throw new Error("Use a JSON draft up to 256 KB");const loaded=await file.text(),next=importWebsiteDraft(loaded,slug);if(dirty&&!window.confirm("Replace the current unsaved draft? Undo can restore it before saving."))return;edit(next);setNotice("JSON imported into the local draft only. Review, save and submit for review before publishing.");});}
  async function run(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice("");
    try {
      await action();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Action unavailable.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  async function load(key: string) {
    if (
      dirty &&
      !window.confirm("Discard unsaved edits and open the saved page?")
    )
      return;
    await run(async () => {
      const row = await request(`${api}/pages/${key}`);
      setHistoryEnd(false);
      setSelected(row);
      setSlug(key);
      resetContent(parseContent(row.draft));
      setDirty(false);
    });
  }
  async function refreshConfirmed(row:PageRow,message:string){
    setSelected(row);setSlug(row.slug);resetContent(parseContent(row.draft));setDirty(false);
    try{
      const current=await request(`${api}/pages/${row.slug}`);setSelected(current);resetContent(parseContent(current.draft));await refresh();setNotice(message);
    }catch{
      setNotice(message+" Refresh was unavailable. The action is confirmed; reload the page for current lists and history. Do not repeat this action.");
    }
  }
  async function save() {
    await run(async () => {
      parseContent(content);
      const row = await request(`${api}/pages/${slug}`, "PUT", {
        version: selected?.version ?? 0,
        content,
      });
      await refreshConfirmed(row,"Draft saved. Published content is unchanged.");
    });
  }
  async function transition(action: string, revision?: number) {
    if (dirty) {
      setNotice("Save your draft before continuing.");
      return;
    }
    if (!selected) return;
    if (
      ["publish", "unpublish"].includes(action) &&
      !window.confirm(
        action === "publish"
          ? content.library?"Publish this reviewed private template library for authorized designers? No website page will be published.":"Publish this reviewed content to the public website? Verify all claims, prices, image rights and contact details first."
          : "Remove this page's published content from the public website?",
      )
    )
      return;
    await run(async () => {
      const confirmed=await request(`${api}/pages/${slug}/${action}`, "POST", {
        version: selected.version,
        revision,
      });
      await refreshConfirmed(confirmed,action === "rollback"
        ? "Revision restored as a draft. Submit for review before publishing."
        : `Page ${action} completed.`);
    });
  }
  function section(index: number, patch: Partial<WebsiteSection>) {
    edit({
      ...content,
      sections: content.sections.map((s, i) =>
        i === index ? { ...s, ...patch } : s,
      ),
    });
  }
  function move(index: number, delta: number) {
    const next = index + delta;
    if (next < 0 || next >= content.sections.length) return;
    edit({ ...content, sections: moveWebsiteSection(content.sections, content.sections[index].id, content.sections[next].id) });
  }
  function addPromotion() {
    if (content.sections.length >= 16) return;
    const ids = new Set(content.sections.map(s => s.id));
    let id = "umrah-promotion";
    for (let n = 2; ids.has(id); n++) id = `umrah-promotion-${n}`;
    edit({ ...content, sections: [...content.sections, {
      id, title: "Plan your Umrah journey", description: "Tell us your dates and preferences for a written quotation.",
      visible: true, layout: "banner",
      promotion: { badge: "Umrah planning", price: "", currency: "PKR", priceNote: "Confirm dates, availability and inclusions with our travel desk.", background: "navy", spacing: "comfortable", alignment: "left" },
      cards: [{ title: "Your journey, our responsibility", text: "", image: "", imageAlt: "", href: "/get-free-quote?service=umrah", label: "Request an Umrah quotation" }],
    }] });
  }
  function beginDrag(e: DragEvent, id: string) {
    if (!canEdit || busy) { e.preventDefault(); return; }
    dragging.current = id;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", id);
  }
  function dropSection(e: DragEvent, id: string) {
    if (!dragging.current || !canEdit || busy) return;
    e.preventDefault();
    edit({ ...content, sections: moveWebsiteSection(content.sections, dragging.current, id) });
    dragging.current = null;
  }
  function create() {
    if (dirty && !window.confirm("Discard unsaved edits and start a new page?"))
      return;
    setSelected(null);
    setSlug("new-page");
    resetContent(emptyWebsitePage());
    setDirty(false);
    setNotice("");
  }
  async function upload() {
    if (!selected) {
      setNotice("Save a page draft before uploading its images.");
      return;
    }
    const image = file.current?.files?.[0];
    if (!image || !alt.trim()) {
      setNotice("Select an image and enter alternative text.");
      return;
    }
    await run(async () => {
      const data = new FormData();
      data.set("file", image);
      const r = await fetch(
        `/api/v1/documents/upload?entityType=cmsPage&entityId=${encodeURIComponent(selected.id)}`,
        {
          method: "POST",
          body: data,
          credentials: "same-origin",
          redirect: "error",
          signal: AbortSignal.timeout(30000),
        },
      );
      if (r.status === 503)
        throw new Error(
          "Uploads remain disabled until storage acceptance is approved.",
        );
      if (!r.ok)
        throw new Error(
          "Upload was not confirmed. Check the file type and your document permissions.",
        );
      const doc = await r.json();
      await request(`${api}/media`, "POST", { documentId: doc.id, alt });
      await refresh();
      if (file.current) file.current.value = "";
      setAlt("");
      setNotice(
        "Private media saved. It becomes public only when referenced by a published page.",
      );
    });
  }
  return (
    <section>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-zayan-blue">
            Website management
          </h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-muted">
            Draft → Preview → Review → Publish. Only published snapshots reach
            the website. Publishing needs a super-admin or an approved
            cms.publish permission.
          </p>
        </div>
        <Link prefetch={false} className={button} href="/admin/leads">
          Website inquiries
        </Link>
      </div>
      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        {[
          ["Drafts", pages.filter((p) => p.reviewState === "DRAFT").length],
          [
            "Pending review",
            pages.filter((p) => p.reviewState === "REVIEW").length,
          ],
          ["Published", pages.filter((p) => p.status === "PUBLISHED").length],
        ].map(([label, n]) => (
          <div
            className="rounded-xl border border-line bg-white p-4"
            key={label}
          >
            <p className="text-sm text-muted">{label}</p>
            <p className="mt-2 text-3xl font-bold text-zayan-blue">{n}</p>
          </div>
        ))}
      </div>
      {notice && (
        <p
          role="status"
          className="mt-5 rounded-xl border border-line bg-white p-4 text-sm leading-6"
        >
          {notice}
        </p>
      )}
      <div className="mt-6 grid items-start gap-6 xl:grid-cols-[15rem_minmax(0,1fr)]">
        <aside className="rounded-xl border border-line bg-white p-4">
          <h2 className="font-bold text-zayan-blue">Pages & settings</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {canEdit && (
              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={create}
              >
                New page
              </button>
            )}
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => {
                if (dirty && !window.confirm("Discard unsaved edits?")) return;
                if (pages.some((p) => p.slug === "home")) {
                  void load("home");
                  return;
                }
                setSelected(null);
                setSlug("home");
                resetContent(defaultHomepage);
                setDirty(false);
              }}
            >
              Homepage
            </button>
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => {
                if (dirty && !window.confirm("Discard unsaved edits?")) return;
                if (pages.some((p) => p.slug === "site-settings")) {
                  void load("site-settings");
                  return;
                }
                setSelected(null);
                setSlug("site-settings");
                resetContent({
                  ...emptyWebsitePage("Website settings"),
                  settings: defaultWebsiteSettings,
                });
                setDirty(false);
              }}
            >
              Website settings
            </button>
            {canDesignDocuments&&<button type="button" className={button} disabled={busy} onClick={()=>{if(dirty&&!window.confirm("Discard unsaved edits?"))return;if(pages.some(p=>p.slug==="studio-library")){void load("studio-library");return;}setSelected(null);setSlug("studio-library");resetContent({...emptyWebsitePage("Reusable website templates"),library:[]});setDirty(false);}}>Reusable templates</button>}
            {canDesignDocuments&&<button type="button" className={button} disabled={busy} onClick={()=>{if(dirty&&!window.confirm("Discard unsaved edits?"))return;if(pages.some(p=>p.slug==="studio-builders")){void load("studio-builders");return;}setSelected(null);setSlug("studio-builders");resetContent({...emptyWebsitePage("Private Studio builders"),studioBuilders:defaultStudioBuilders});setDirty(false);}}>Studio builders</button>}
            {canDesignDocuments&&<button type="button" className={button} disabled={busy} onClick={()=>{if(dirty&&!window.confirm("Discard unsaved edits?"))return;if(pages.some(p=>p.slug==="internal-forms")){void load("internal-forms");return;}setSelected(null);setSlug("internal-forms");resetContent({...emptyWebsitePage("Private internal forms"),internalForms:[]});setDirty(false);}}>Internal custom fields</button>}
            {canDesignDocuments&&<button type="button" className={button} disabled={busy} onClick={()=>{if(dirty&&!window.confirm("Discard unsaved edits?"))return;if(pages.some(p=>p.slug==="document-layout")){void load("document-layout");return;}setSelected(null);setSlug("document-layout");resetContent({...emptyWebsitePage("Private document presentation"),documentLayout:defaultDocumentLayout});setDirty(false);}}>Document presentation</button>}
          </div>
          <ul className="mt-4 space-y-2">
            {pages.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  disabled={busy}
                  className="w-full rounded-lg border border-line p-3 text-left text-sm disabled:opacity-50"
                  onClick={() => load(p.slug)}
                >
                  <span className="block font-bold">{p.slug}</span>
                  <span className="mt-1 block text-xs text-muted">
                    {p.reviewState} · v{p.version}
                    {p.publishedVersion !== null
                      ? ` · live v${p.publishedVersion}`
                      : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </aside>
        <div className="min-w-0 space-y-6">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
            className="rounded-xl border border-line bg-white p-5"
          >
            <h2 className="text-xl font-bold text-zayan-blue">
              {selected ? `Editing ${selected.slug}` : "Prepare a new draft"}
            </h2>
            <p className="mt-2 text-sm text-muted">
              {content.library?"Private reusable templates. Publishing makes copies available to authorized designers, without publishing any website page.":content.studioBuilders?"Private Studio builders. Reviewed publication configures internal workflows, queries and dashboards.":content.internalForms?"Private internal form definitions. Save, review and publish to apply fields on saved lead/customer records.":content.documentLayout?"Private document presentation. Save a draft, check its PDF sample, then review and publish for subsequent PDF generation.":<>Use home for the homepage, site-settings for branding, or a page
              slug such as flights, about, terms or refund-policy. Other slugs
              appear at /pages/your-slug. Travel entries are grouped by
              category.</>}
            </p>
            <div role="group" aria-label="Draft tools" className="mt-4 flex flex-wrap gap-3">
              {canEdit&&!content.settings&&!content.documentLayout&&!content.internalForms&&!content.studioBuilders&&!content.library&&<button type="button" className={button} disabled={busy} onClick={duplicatePage}>Duplicate page draft</button>}
              {canDesignDocuments&&canEdit&&!content.settings&&!content.documentLayout&&!content.internalForms&&!content.studioBuilders&&!content.library&&<><button type="button" className={button} disabled={busy} onClick={()=>void copyToLibrary()}>Copy page to template library</button><label>Copy section to library<select aria-label="Copy section to template library" value="" disabled={busy} onChange={e=>{if(e.target.value)void copyToLibrary(e.target.value);}}><option value="">Choose section</option>{content.sections.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}</select></label></>}
              {canDesignDocuments&&canEdit&&templates.length>0&&<label>Published page template<select aria-label="Apply published page template" value="" disabled={busy} onChange={e=>void applyTemplate(e.target.value,"page")}><option value="">Choose page template</option>{templates.filter(t=>t.kind==="page").map(t=><option value={t.id} key={t.id}>{t.name}</option>)}</select></label>}
              {canDesignDocuments&&canEdit&&!content.settings&&!content.documentLayout&&!content.internalForms&&!content.studioBuilders&&!content.library&&templates.some(t=>t.kind==="section")&&<label>Published section template<select aria-label="Insert published section template" value="" disabled={busy||content.sections.length>=16} onChange={e=>void applyTemplate(e.target.value,"section")}><option value="">Choose section template</option>{templates.filter(t=>t.kind==="section").map(t=><option value={t.id} key={t.id}>{t.name}</option>)}</select></label>}
              <button type="button" className={button} disabled={busy||!canEdit||!draftHistory.past.length} onClick={()=>moveDraft("undo")}>Undo draft edit</button>
              <button type="button" className={button} disabled={busy||!canEdit||!draftHistory.future.length} onClick={()=>moveDraft("redo")}>Redo draft edit</button>
              <button type="button" className={button} disabled={busy} onClick={exportDraft}>Export draft JSON</button>
              {canEdit&&<label className={button}>Import draft JSON<input aria-label="Import draft JSON" className="mt-2 block max-w-full" type="file" accept="application/json,.json" disabled={busy} onChange={event=>{const file=event.target.files?.[0];event.target.value="";if(file)void importDraft(file);}}/></label>}
            </div>
            <p className="mt-2 text-sm text-muted">Undo/redo keeps up to 20 unsaved edits on this page and resets on save, load or revision restore. Import/export transfers configuration, not CRM records or file bytes. Imports stay local until saved; publishing still requires review and permission. Image references must exist in the target media library.</p>
            <fieldset disabled={busy || !canEdit} className="mt-5 space-y-5">
              {content.library?<WebsiteLibraryFields value={content.library} onChange={library=>edit({...content,library})}/>:content.studioBuilders?<StudioBuilderFields value={content.studioBuilders} onChange={studioBuilders=>edit({...content,studioBuilders})}/>:content.internalForms?<InternalFormFields value={content.internalForms} onChange={internalForms=>edit({...content,internalForms})}/>:content.documentLayout?<DocumentLayoutFields value={content.documentLayout} onChange={documentLayout=>edit({...content,documentLayout})}/>:<>
              <label className="block text-sm font-semibold">
                Page slug
                <input
                  className={control}
                  pattern={htmlPatterns.pageSlug}
                  value={slug}
                  disabled={!!selected}
                  required
                  onChange={(e) => {
                    setSlug(e.target.value);
                    setDirty(true);
                  }}
                />
              </label>
              <label className="block text-sm font-semibold">
                Travel category
                <select
                  className={control}
                  value={content.category}
                  onChange={(e) =>
                    edit({ ...content, category: e.target.value })
                  }
                >
                  {categories.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <Text
                label="Page / SEO title"
                value={content.title}
                onChange={(v) => edit({ ...content, title: v })}
              />
              <Text
                label="Intro / SEO description"
                value={content.summary}
                multiline
                onChange={(v) => edit({ ...content, summary: v })}
              />
              <Text
                label="Eyebrow"
                value={content.eyebrow}
                onChange={(v) => edit({ ...content, eyebrow: v })}
              />
              <Text
                label="Page text (plain text)"
                value={content.body}
                multiline
                onChange={(v) => edit({ ...content, body: v })}
              />
              <label className="block text-sm font-semibold">
                Hero image
                <select
                  className={control}
                  value={content.image}
                  onChange={(e) =>
                    edit({
                      ...content,
                      image: e.target.value,
                      imageAlt:
                        media.find(
                          (m) =>
                            `/api/public/website/media/${m.id}` ===
                            e.target.value,
                        )?.alt || "",
                    })
                  }
                >
                  <option value="">Default illustration</option>
                  {media.map((m) => (
                    <option
                      key={m.id}
                      value={`/api/public/website/media/${m.id}`}
                    >
                      {m.alt}
                    </option>
                  ))}
                </select>
              </label>
              <Text
                label="Hero alternative text"
                value={content.imageAlt}
                onChange={(v) => edit({ ...content, imageAlt: v })}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <Text
                  label="Button text"
                  value={content.actionLabel}
                  onChange={(v) => edit({ ...content, actionLabel: v })}
                />
                <Text
                  label="Button destination (public path)"
                  value={content.actionHref}
                  onChange={(v) => edit({ ...content, actionHref: v })}
                />
              </div>
              {slug === "home" && (
                <div className="space-y-3 rounded-lg border border-line p-4">
                  <label className="flex min-h-11 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={content.searchEnabled !== false}
                      onChange={(e) =>
                        edit({ ...content, searchEnabled: e.target.checked })
                      }
                    />
                    Show inquiry search panel
                  </label>
                  <Text
                    label="Search panel label"
                    value={content.searchTitle || "Plan a travel inquiry"}
                    onChange={(v) => edit({ ...content, searchTitle: v })}
                  />
                </div>
              )}
              {content.settings && (
                <SettingsFields content={content} edit={edit} media={media} />
              )}
              <h3 className="text-lg font-bold text-zayan-blue">
                Sections in display order
              </h3>
              {slug === "home" && <button type="button" className={button}
                disabled={content.sections.length >= 16} onClick={addPromotion}>Add Umrah promotional banner</button>}
              <p className="text-sm text-muted">Drag a section handle onto another section to reposition it, or use Move up / Move down.</p>
              <ol aria-label="Section order" className="grid gap-2 rounded-xl border border-line p-3">
                {content.sections.map((s, i) => <li key={i}>
                  <button type="button" className={`${button} w-full cursor-grab text-left`}
                    draggable={!busy && canEdit} aria-label={`Reorder ${s.title}`}
                    onDragStart={e => beginDrag(e, s.id)}
                    onDragOver={e => { if (dragging.current) e.preventDefault(); }}
                    onDrop={e => dropSection(e, s.id)}
                    onDragEnd={() => { dragging.current = null; }}>
                    ↕ {i + 1}. {s.title}{!s.visible ? " (hidden)" : ""}
                  </button>
                </li>)}
              </ol>
              {content.sections.map((s, i) => (
                <fieldset
                  key={i}
                  className="space-y-4 rounded-xl border border-line bg-sky-50/50 p-4"
                  onDragOver={(e) => { if (dragging.current) e.preventDefault(); }}
                  onDrop={e => dropSection(e, s.id)}
                >
                  <legend className="px-2 font-bold">Section {i + 1}</legend>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={button} draggable={!busy && canEdit}
                      aria-label={`Drag ${s.title}`}
                      onDragStart={e => beginDrag(e, s.id)}
                      onDragEnd={() => { dragging.current = null; }}>Drag section ↕</button>
                    <button
                      type="button"
                      className={button}
                      onClick={() => move(i, -1)}
                    >
                      Move up
                    </button>
                    <button
                      type="button"
                      className={button}
                      onClick={() => move(i, 1)}
                    >
                      Move down
                    </button>
                    <button
                      type="button"
                      className={button}
                      onClick={() =>
                        edit({
                          ...content,
                          sections: content.sections.filter((_, j) => j !== i),
                        })
                      }
                    >
                      Remove section
                    </button>
                  </div>
                  <Text
                    label="Section ID"
                    value={s.id}
                    onChange={(v) => section(i, { id: v })}
                  />
                  <Text
                    label="Heading"
                    value={s.title}
                    onChange={(v) => section(i, { title: v })}
                  />
                  <Text
                    label="Description"
                    value={s.description}
                    onChange={(v) => section(i, { description: v })}
                  />
                  <label className="flex min-h-11 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={s.visible}
                      onChange={(e) =>
                        section(i, { visible: e.target.checked })
                      }
                    />
                    Show section
                  </label>
                  <label className="block text-sm font-semibold">
                    Layout
                    <select
                      className={control}
                      value={s.layout}
                      disabled={!!s.promotion}
                      onChange={(e) =>
                        section(i, {
                          layout: e.target.value as WebsiteSection["layout"],
                        })
                      }
                    >
                      <option value="cards">Cards</option>
                      <option value="banner">Banner</option>
                      <option value="testimonials">Testimonials</option>
                      <option value="faq">Frequently asked questions</option>
                      <option value="gallery">Image gallery</option>
                    </select>
                  </label>
                  {s.promotion && <div className="grid gap-4 sm:grid-cols-2">
                    <Text label="Promotional text" value={s.promotion.badge}
                      onChange={v => section(i, { promotion: { ...s.promotion!, badge: v } })} />
                    <label className="block text-sm font-semibold">Package price (optional)
                      <input className={control} inputMode="decimal" value={s.promotion.price}
                        pattern="(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?" maxLength={15}
                        onChange={e => section(i, { promotion: { ...s.promotion!, price: e.target.value } })} />
                    </label>
                    <label className="block text-sm font-semibold">Promotional currency
                      <select aria-label="Promotional currency" className={control} value={s.promotion.currency} onChange={e => section(i, { promotion: { ...s.promotion!, currency: e.target.value as NonNullable<WebsiteSection["promotion"]>["currency"] } })}>
                        {["PKR", "SAR", "USD"].map(c => <option key={c}>{c}</option>)}
                      </select>
                    </label>
                    <Text label="Price conditions" value={s.promotion.priceNote}
                      onChange={v => section(i, { promotion: { ...s.promotion!, priceNote: v } })} />
                    <label className="block text-sm font-semibold">Banner colour
                      <select aria-label="Banner colour" className={control} value={s.promotion.background} onChange={e => section(i, { promotion: { ...s.promotion!, background: e.target.value as NonNullable<WebsiteSection["promotion"]>["background"] } })}>
                        <option value="navy">Brand navy #0B3D6E</option><option value="orange">Brand orange #E86A17</option><option value="white">White</option><option value="sky">Light blue</option>
                      </select>
                    </label>
                    <label className="block text-sm font-semibold">Banner spacing
                      <select aria-label="Banner spacing" className={control} value={s.promotion.spacing} onChange={e => section(i, { promotion: { ...s.promotion!, spacing: e.target.value as NonNullable<WebsiteSection["promotion"]>["spacing"] } })}>
                        <option value="compact">Compact</option><option value="comfortable">Comfortable</option><option value="generous">Generous</option>
                      </select>
                    </label>
                    <label className="block text-sm font-semibold">Banner alignment
                      <select aria-label="Banner alignment" className={control} value={s.promotion.alignment} onChange={e => section(i, { promotion: { ...s.promotion!, alignment: e.target.value as NonNullable<WebsiteSection["promotion"]>["alignment"] } })}>
                        <option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option>
                      </select>
                    </label>
                  </div>}
                  {s.cards.map((c, j) => (
                    <div
                      key={j}
                      className="space-y-3 rounded-lg border border-line bg-white p-4"
                    >
                      <Text
                        label={s.layout === "faq" ? `Question ${j + 1}` : s.layout === "gallery" ? `Caption ${j + 1}` : `Card ${j + 1} title`}
                        value={c.title}
                        onChange={(v) =>
                          section(i, {
                            cards: s.cards.map((x, k) =>
                              k === j ? { ...x, title: v } : x,
                            ),
                          })
                        }
                      />
                      <Text
                        label={s.layout === "faq" ? `Answer ${j + 1}` : s.layout === "gallery" ? `Gallery description ${j + 1}` : "Card text"}
                        value={c.text}
                        multiline
                        onChange={(v) =>
                          section(i, {
                            cards: s.cards.map((x, k) =>
                              k === j ? { ...x, text: v } : x,
                            ),
                          })
                        }
                      />
                      <Text
                        label="Link text"
                        value={c.label}
                        onChange={(v) =>
                          section(i, {
                            cards: s.cards.map((x, k) =>
                              k === j ? { ...x, label: v } : x,
                            ),
                          })
                        }
                      />
                      <Text
                        label="Public link"
                        value={c.href}
                        onChange={(v) =>
                          section(i, {
                            cards: s.cards.map((x, k) =>
                              k === j ? { ...x, href: v } : x,
                            ),
                          })
                        }
                      />
                      <label className="block text-sm font-semibold">
                        Card image
                        <select
                          aria-label={s.layout === "gallery" ? `Gallery image ${j + 1}` : undefined}
                          className={control}
                          value={c.image}
                          onChange={(e) =>
                            section(i, {
                              cards: s.cards.map((x, k) =>
                                k === j
                                  ? {
                                      ...x,
                                      image: e.target.value,
                                      imageAlt:
                                        media.find(
                                          (m) =>
                                            `/api/public/website/media/${m.id}` ===
                                            e.target.value,
                                        )?.alt || "",
                                    }
                                  : x,
                              ),
                            })
                          }
                        >
                          <option value="">No image</option>
                          {media.map((m) => (
                            <option
                              key={m.id}
                              value={`/api/public/website/media/${m.id}`}
                            >
                              {m.alt}
                            </option>
                          ))}
                        </select>
                      </label>
                      <Text
                        label="Image alternative text"
                        value={c.imageAlt}
                        onChange={(v) =>
                          section(i, {
                            cards: s.cards.map((x, k) =>
                              k === j ? { ...x, imageAlt: v } : x,
                            ),
                          })
                        }
                      />
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className={button} disabled={!!s.promotion||j===0} aria-label={`Move item ${j+1} up in ${s.id}`} onClick={()=>section(i,{cards:moveWebsiteCard(s.cards,j,j-1)})}>Move item up</button>
                        <button type="button" className={button} disabled={!!s.promotion||j===s.cards.length-1} aria-label={`Move item ${j+1} down in ${s.id}`} onClick={()=>section(i,{cards:moveWebsiteCard(s.cards,j,j+1)})}>Move item down</button>
                      </div>
                      <button
                        type="button"
                        className={button}
                        disabled={!!s.promotion}
                        onClick={() =>
                          section(i, {
                            cards: s.cards.filter((_, k) => k !== j),
                          })
                        }
                      >
                        Remove card
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className={button}
                    disabled={!!s.promotion || s.cards.length >= 12}
                    onClick={() =>
                      section(i, {
                        cards: [
                          ...s.cards,
                          {
                            title: s.layout === "faq" ? "New question" : s.layout === "gallery" ? "New caption" : "New card",
                            text: "",
                            image: "",
                            imageAlt: "",
                            href: "",
                            label: "",
                          },
                        ],
                      })
                    }
                  >
                    {s.layout === "faq" ? "Add question" : s.layout === "gallery" ? "Add gallery image" : "Add card"}
                  </button>
                </fieldset>
              ))}
              <button
                type="button"
                className={button}
                disabled={content.sections.length >= 16}
                onClick={() =>
                  edit({
                    ...content,
                    sections: [
                      ...content.sections,
                      {
                        id: `section-${Date.now()}`,
                        title: "New section",
                        description: "",
                        visible: true,
                        layout: "cards",
                        cards: [],
                      },
                    ],
                  })
                }
              >
                Add section
              </button>
              <button type="button" className={button} disabled={content.sections.length >= 16}
                onClick={() => edit({...content, sections:[...content.sections,{id:`faq-${Date.now()}`,title:"Frequently asked questions",description:"",visible:true,layout:"faq",cards:[{title:"New question",text:"",image:"",imageAlt:"",href:"",label:""}]}]})}>Add FAQ section</button>
              <button type="button" className={button} disabled={content.sections.length >= 16}
                onClick={()=>edit({...content,sections:[...content.sections,{id:`gallery-${Date.now()}`,title:"Image gallery",description:"",visible:true,layout:"gallery",cards:[{title:"New caption",text:"",image:"",imageAlt:"",href:"",label:""}]}]})}>Add gallery section</button>
              </>}
              <div>
                <button className="website-cta" type="submit">
                  Save draft
                </button>
              </div>
            </fieldset>
          </form>
          {content.documentLayout&&selected&&<a className={button} href={"/api/v1/documents/layout-preview"+(content.documentLayout.quotation?"?template=quotation":"")} target="_blank" rel="noopener">Open saved draft PDF sample</a>}
          {content.documentLayout?.quotation&&selected&&<a className={button} href="/api/v1/documents/layout-preview?template=quotation&mode=EXCLUDED" target="_blank" rel="noopener">Open price-excluded draft PDF sample</a>}
          {content.settings ? <><p className="text-sm text-muted">Theme preview uses a sample homepage and CRM accent samples. Publishing changes the central site settings; existing workspace light/dark preferences are retained.</p><WebsitePreviewFrame><WebsiteThemePreview settings={content.settings}/></WebsitePreviewFrame></> : content.sections.some(s => (s.promotion || s.layout === "faq" || s.layout === "gallery") && s.visible) && <WebsitePreviewFrame>
            <WebsiteSections privatePreview sections={content.sections.filter(s => s.promotion || s.layout === "faq" || s.layout === "gallery")} />
          </WebsitePreviewFrame>}
          <div className="flex flex-wrap gap-3">
            {selected && (
              <>
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => load(selected.slug)}
                >
                  Reload saved page
                </button>
                <Link
                  prefetch={false}
                  className={button}
                  target="_blank"
                  rel="noopener noreferrer"
                  href={`/admin/website/preview/${selected.slug}`}
                >
                  Preview saved draft ↗
                </Link>
                {canEdit && (
                  <button
                    type="button"
                    className={button}
                    disabled={busy || dirty}
                    onClick={() => transition("review")}
                  >
                    Submit for review
                  </button>
                )}
                {canPublish && (
                  <>
                    <button
                      type="button"
                      className="website-cta"
                      disabled={
                        busy || dirty || selected.reviewState !== "REVIEW"
                      }
                      onClick={() => transition("publish")}
                    >
                      Publish reviewed content
                    </button>
                    <button
                      type="button"
                      className={button}
                      disabled={busy || selected.status !== "PUBLISHED"}
                      onClick={() => transition("unpublish")}
                    >
                      Unpublish
                    </button>
                  </>
                )}
              </>
            )}
          </div>
          {selected?.revisions && (
            <section className="rounded-xl border border-line bg-white p-5">
              <h2 className="text-xl font-bold text-zayan-blue">
                Revision history
              </h2>
              <p className="mt-2 text-sm text-muted">
                Restoring creates a new draft; review and publishing are still
                required.
              </p>
              <ul className="mt-4 space-y-3">
                {selected.revisions.map((r) => (
                  <li
                    key={r.version}
                    className="flex flex-wrap items-center justify-between gap-3 text-sm"
                  >
                    <span>
                      v{r.version} · {r.action} ·{" "}
                      {new Date(r.createdAt).toLocaleString()}
                    </span>
                    {canEdit && (
                      <button
                        type="button"
                        className={button}
                        disabled={busy || dirty}
                        onClick={() => transition("rollback", r.version)}
                      >
                        Restore as draft
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {selected.revisions.length >= 40 && !historyEnd && (
                <button
                  type="button"
                  className={`${button} mt-4`}
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const last =
                        selected.revisions![selected.revisions!.length - 1]
                          .version;
                      const older = await request(
                        `${api}/pages/${slug}/revisions?before=${last}`,
                      );
                      setSelected({
                        ...selected,
                        revisions: [...selected.revisions!, ...older],
                      });
                      setHistoryEnd(older.length < 40);
                    })
                  }
                >
                  Show older revisions
                </button>
              )}
            </section>
          )}
          <section className="rounded-xl border border-line bg-white p-5">
            <h2 className="text-xl font-bold text-zayan-blue">Media library</h2>
            <p className="mt-2 text-sm leading-6 text-muted">
              Use only approved public website images. Never upload passports,
              customer records or private documents here. Production uploads
              remain gated by storage acceptance. Removing an unused library
              entry retains its private storage object.
            </p>
            {canEdit && (
              <div className="mt-4 space-y-4">
                <label className="block text-sm font-semibold">
                  JPEG, PNG or WebP image
                  <input
                    ref={file}
                    className={control}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={busy}
                  />
                </label>
                <Text
                  label="Image description / alternative text"
                  value={alt}
                  onChange={setAlt}
                />
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={upload}
                >
                  Upload private image
                </button>
              </div>
            )}
            <WebsiteMediaTools items={media} canEdit={canEdit} onRefresh={refresh}/>

          </section>
        </div>
      </div>
    </section>
  );
}
function SettingsFields({
  content,
  edit,
  media,
}: {
  content: WebsiteContent;
  edit: (c: WebsiteContent) => void;
  media: Media[];
}) {
  const s = content.settings!;
  const set = (key: string, value: unknown) =>
    edit({ ...content, settings: { ...s, [key]: value } });
  return (
    <fieldset className="space-y-4 rounded-xl border border-line p-4">
      <legend className="font-bold">Branding & contact settings</legend>
      <InquiryFormConfiguration forms={s.inquiryForms} onChange={value=>set("inquiryForms",value)}/>
      <fieldset className="space-y-3 rounded border border-line p-4"><legend>Central theme settings</legend>
      <label className="flex gap-2"><input type="checkbox" checked={!!s.theme} onChange={e=>set("theme",e.target.checked?{palette:"classic",corners:"soft",spacing:"comfortable",workspaceAccent:"classic"}:undefined)}/>Enable central theme settings</label>
      <p className="text-sm text-muted">Approved colour combinations only. Changes remain a draft until review and publish. Disable to restore the existing appearance. Existing workspace light/dark preference and financial colours are retained. Refresh existing tabs after publishing to load the new theme.</p>
      {s.theme && <div className="grid gap-3 sm:grid-cols-2">{([
        ["palette","Public colour palette",[["classic","Zayan navy and orange"],["ocean","Ocean"],["forest","Forest"]]],
        ["corners","Public corners",[["soft","Soft"],["square","Square"]]],
        ["spacing","Public section spacing",[["comfortable","Comfortable"],["compact","Compact"]]],
        ["workspaceAccent","CRM accent palette",[["classic","Keep existing CRM accents"],["ocean","Ocean"],["forest","Forest"]]],
        ["fontFamily","Public font family",[["","Keep existing typography"],["brand","Existing brand font"],["system","System sans serif"],["serif","Classic serif"]]],
        ["textSize","Public reading text size",[["","Keep existing text sizes"],["standard","Standard · 16px at default zoom"],["large","Large · 18px at default zoom"]]],
        ["cardShadow","Public card shadows",[["","Keep existing card shadows"],["none","Flat · no shadow"],["soft","Soft shadow"],["raised","Raised shadow"]]],
      ] as const).map(([key,label,options])=><label key={key} className="grid gap-1">{label}<select aria-label={label} className={control} value={s.theme![key]??""} onChange={e=>set("theme",{...s.theme!,[key]:e.target.value||undefined})}>{options.map(([value,title])=><option key={value} value={value}>{title}</option>)}</select></label>)}</div>}
      </fieldset>
      {(
        [
          ["companyName", "Company name"],
          ["tagline", "Tagline"],
          ["email", "Email"],
          ["address", "Address"],
          ["whatsapp", "WhatsApp international digits"],
          ["announcement", "Announcement"],
          ["seoTitle", "SEO default title"],
          ["seoDescription", "SEO default description"],
        ] as const
      ).map(([key, label]) => (
        <Text
          key={key}
          label={label}
          value={s[key]}
          onChange={(v) => set(key, v)}
        />
      ))}
      <Text
        label="Phone numbers, separated by commas"
        value={s.phones.join(", ")}
        onChange={(v) =>
          set(
            "phones",
            v.split(",").map((p) => p.trim()),
          )
        }
      />
      <label className="block text-sm font-semibold">
        Approved logo
        <select
          className={control}
          value={s.logo}
          onChange={(e) => {
            const m = media.find(
              (m) => `/api/public/website/media/${m.id}` === e.target.value,
            );
            edit({
              ...content,
              settings: { ...s, logo: e.target.value, logoAlt: m?.alt || "" },
            });
          }}
        >
          <option value="">Keep existing text/monogram</option>
          {media.map((m) => (
            <option key={m.id} value={`/api/public/website/media/${m.id}`}>
              {m.alt}
            </option>
          ))}
        </select>
      </label>
      {(
        [
          ["nav", "Navigation"],
          ["social", "Social links"],
        ] as const
      ).map(([key, label]) => (
        <div key={key}>
          <h3 className="font-bold">{label}</h3>
          {s[key].map((n, i) => (
            <div
              key={i}
              className="my-3 grid gap-3 rounded-lg border border-line p-3 sm:grid-cols-2"
            >
              <Text
                label="Label"
                value={n.label}
                onChange={(v) =>
                  set(
                    key,
                    s[key].map((x, j) => (j === i ? { ...x, label: v } : x)),
                  )
                }
              />
              <Text
                label={key === "social" ? "HTTPS destination" : "Public path"}
                value={n.href}
                onChange={(v) =>
                  set(
                    key,
                    s[key].map((x, j) => (j === i ? { ...x, href: v } : x)),
                  )
                }
              />
              <button
                type="button"
                className={button}
                onClick={() =>
                  set(
                    key,
                    s[key].filter((_, j) => j !== i),
                  )
                }
              >
                Remove link
              </button>
            </div>
          ))}
          <button
            type="button"
            className={button}
            onClick={() =>
              set(key, [...s[key], { label: "New link", href: "" }])
            }
          >
            Add link
          </button>
        </div>
      ))}
    </fieldset>
  );
}
