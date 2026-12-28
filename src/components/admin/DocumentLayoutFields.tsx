"use client";
import { useRef, type DragEvent } from "react";
import { protectedDocumentFamilies, type ProtectedDocumentFamily, defaultQuotationTemplate, moveQuotationBlock, type QuotationBlock, documentLayoutPalette, type DocumentLayout } from "../../../backend/packages/config/document-layout.cjs";
export function DocumentLayoutFields({ value, onChange }: {
    value: DocumentLayout;
    onChange: (value: DocumentLayout) => void;
}) {
    const palette = documentLayoutPalette(value);
    const dragging = useRef<QuotationBlock | null>(null);
    const labels: Record<QuotationBlock, string> = { details: "Document details", items: "Quotation items", totals: "Financial totals", terms: "Terms and instructions" };
    const move = (from: QuotationBlock, to: QuotationBlock) => { if (value.quotation)
        onChange({ ...value, quotation: { ...value.quotation, order: moveQuotationBlock(value.quotation.order, from, to) } }); };
    const dragStart = (event: DragEvent<HTMLButtonElement>, block: QuotationBlock) => { if (event.currentTarget.matches(":disabled")) {
        event.preventDefault();
        return;
    } dragging.current = block; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", block); };
    return <fieldset className="space-y-4"><legend>Private document presentation</legend><p>Uses the existing A4 PDF renderer for service documents and internal reports. Financial data, price visibility and internal-report warnings remain controlled by each document. This config contains presentation only, never customer records. Use printable English text supported by the existing PDF font.</p>
 <label className="grid gap-1">Document palette<select aria-label="Document palette" className="rounded border border-line bg-white p-3 text-foreground" value={value.palette} onChange={e => onChange({ ...value, palette: e.target.value as DocumentLayout["palette"] })}><option value="classic">Classic navy and orange</option><option value="ocean">Ocean</option><option value="forest">Forest</option></select></label>
 {([["tagline", "Document tagline", 80], ["agencySignature", "Agency signature label", 60], ["customerSignature", "Customer signature label", 60]] as const).map(([key, label, max]) => <label key={key} className="grid gap-1">{label}<input aria-label={label} className="rounded border border-line bg-white p-3 text-foreground" maxLength={max} required={key === "agencySignature" || key === "customerSignature"} value={value[key]} onChange={e => onChange({ ...value, [key]: e.target.value })}/></label>)}
 <fieldset className="space-y-3 rounded border border-line p-4"><legend>Quotation body designer</legend>
 <label className="flex gap-2"><input aria-label="Enable quotation body designer" type="checkbox" checked={!!value.quotation} onChange={e => onChange({ ...value, quotation: e.target.checked ? { ...defaultQuotationTemplate, order: [...defaultQuotationTemplate.order] } : undefined })}/>Enable custom quotation block order</label>
 <p className="text-sm text-muted">Drag a block handle onto another block or use Move up/down. Each details/items/totals/terms block must appear once. The quotation number, stored currency, repeating item rows and authorised totals are bound by the server, not typed into this template. Price-excluded PDFs still hide selling amounts. Service invoices and receipts can be configured independently below.</p>
 {value.quotation && <><label className="grid gap-1">Quotation subheading<input aria-label="Quotation subheading" className="rounded border border-line bg-white p-3 text-foreground" maxLength={80} value={value.quotation.subheading} onChange={e => onChange({ ...value, quotation: { ...value.quotation!, subheading: e.target.value } })}/></label>
 <ol aria-label="Quotation document blocks" className="grid gap-3">{value.quotation.order.map((block, index) => <li key={block} data-quotation-block={block} className="space-y-2 rounded border border-line bg-white p-3 text-foreground" onDragOver={e => { if (dragging.current)
                e.preventDefault(); }} onDrop={e => { e.preventDefault(); if (dragging.current)
                move(dragging.current, block); dragging.current = null; }}>
 <button type="button" draggable aria-label={"Drag " + labels[block]} className="min-h-11 cursor-grab font-bold" onDragStart={e => dragStart(e, block)} onDragEnd={() => { dragging.current = null; }}>{index + 1}. {labels[block]}</button>
 <p className="text-sm text-muted">{block === "items" ? "Repeats the recorded description, quantity and permitted selling price for each item." : block === "totals" ? "Uses recorded subtotal, discount, tax and net; no editable formulas." : block === "terms" ? "Shows recorded quotation terms and existing company terms once. Quotation-specific free text is omitted in price-excluded output." : "Uses the recorded quotation number, date, currency and customer."}</p>
 <div className="flex flex-wrap gap-2"><button type="button" aria-label={"Move " + labels[block] + " up"} disabled={index === 0} className="min-h-11 rounded border border-line px-3 disabled:opacity-50" onClick={() => move(block, value.quotation!.order[index - 1])}>Move up</button><button type="button" aria-label={"Move " + labels[block] + " down"} disabled={index === value.quotation!.order.length - 1} className="min-h-11 rounded border border-line px-3 disabled:opacity-50" onClick={() => move(block, value.quotation!.order[index + 1])}>Move down</button></div>
 </li>)}</ol></>}
 </fieldset>
 {(Object.keys(protectedDocumentFamilies) as ProtectedDocumentFamily[]).map(family=><ProtectedFamilyFields key={family} family={family} value={value} onChange={onChange}/>)}
 <figure aria-label="Document layout sample" className="overflow-hidden rounded border border-line bg-white text-slate-800"><div data-document-palette={value.palette} className="p-5" style={{ background: palette.header, color: "white" }}><strong>Company name from company profile</strong><p>{value.tagline}</p></div><div className="space-y-3 p-5"><p className="font-bold">SAMPLE - NOT VALID FOR TRAVEL OR PAYMENT</p>{value.quotation ? <><h3>{value.quotation.subheading}</h3>{value.quotation.order.map(block => <div key={block} data-quotation-preview-block={block} className="rounded border border-line p-3"><strong>{labels[block]}</strong><p className="text-sm">{block === "items" ? "[Repeating recorded quotation item rows]" : block === "totals" ? "[Recorded selling totals - hidden in price-excluded mode]" : block === "terms" ? "[Company terms; quotation-specific terms in price-included mode only]" : "[Recorded number, date, currency and customer]"}</p></div>)}</> : <p>Existing document data and price controls</p>}<div className="grid gap-3 sm:grid-cols-2"><span>{value.agencySignature}</span><span>{value.customerSignature}</span></div><p className="border-t pt-3" style={{ borderColor: palette.line }}>Company name | Page 1 of 1</p></div><figcaption className="border-t border-line p-3 text-sm">Layout sample only. Save the draft and open its PDF sample to verify the actual PDF renderer. Publishing applies this presentation to subsequently generated PDFs.</figcaption></figure>
 </fieldset>;
}

function ProtectedFamilyFields({family,value,onChange}:{family:ProtectedDocumentFamily;value:DocumentLayout;onChange:(v:DocumentLayout)=>void}){
 const title={serviceInvoice:"Service invoice",receipt:"Receipt",ticketInvoice:"Ticket invoice",ticketRefund:"Ticket refund",receiptBatch:"Receipt batch"}[family];const template=value[family];
 const dragging=useRef<QuotationBlock|null>(null);
 const blocks:QuotationBlock[]=protectedDocumentFamilies[family];
 const change=(order:QuotationBlock[],subheading=template?.subheading??"")=>onChange({...value,[family]:{order,subheading}});
 const move=(from:QuotationBlock,to:QuotationBlock)=>{if(template)change(moveQuotationBlock(template.order,from,to));};
 return <fieldset className="space-y-3 rounded border border-line p-4"><legend>{title} body designer</legend>
 <label className="flex gap-2"><input type="checkbox" aria-label={"Enable "+title+" body designer"} checked={!!template} onChange={e=>onChange({...value,[family]:e.target.checked?{order:blocks,subheading:""}:undefined})}/>Enable custom {title.toLowerCase()} block order</label>
 <p className="text-sm text-muted">Required server-owned blocks remain present. Recorded amounts, cancellation status, currencies, passenger information and price visibility cannot be edited by this template.</p>
 {template&&<><label className="grid gap-1">{title} subheading<input className="rounded border border-line p-3" aria-label={title+" subheading"} maxLength={80} value={template.subheading} onChange={e=>change(template.order,e.target.value)}/></label>
 <ol aria-label={title+" document blocks"} className="space-y-2">{template.order.map((block,index)=><li key={block} data-family-block={family+"-"+block} className="rounded border border-line p-3" onDragOver={e=>{if(dragging.current)e.preventDefault();}} onDrop={e=>{e.preventDefault();if(dragging.current)move(dragging.current,block);dragging.current=null;}}>
 <button type="button" draggable aria-label={"Drag "+title+" "+block} onDragStart={e=>{if(e.currentTarget.matches(":disabled")){e.preventDefault();return;}dragging.current=block;e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",block);}} onDragEnd={()=>{dragging.current=null;}}>{index+1}. {block}</button>
 <div className="flex gap-2"><button type="button" aria-label={"Move "+title+" "+block+" up"} disabled={index===0} onClick={()=>move(block,template.order[index-1])}>Move up</button><button type="button" aria-label={"Move "+title+" "+block+" down"} disabled={index===template.order.length-1} onClick={()=>move(block,template.order[index+1])}>Move down</button></div></li>)}</ol>
 <p className="text-sm text-muted">Save the private draft before opening its sample. These PDFs use synthetic values and never read customer records.</p>
 <a className="block underline" target="_blank" rel="noopener noreferrer" href={"/api/v1/documents/layout-preview?template="+family}>Open saved {title.toLowerCase()} draft PDF sample</a>
 <a className="block underline" target="_blank" rel="noopener noreferrer" href={"/api/v1/documents/layout-preview?template="+family+"&mode=EXCLUDED"}>Open price-excluded {title.toLowerCase()} draft PDF sample</a>
 </>}
 </fieldset>;
}
