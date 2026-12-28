"use client";
import { documentLayoutPalette, type DocumentLayout } from "../../../backend/packages/config/document-layout.cjs";
export function DocumentLayoutFields({ value, onChange }: {
    value: DocumentLayout;
    onChange: (value: DocumentLayout) => void;
}) {
    const palette = documentLayoutPalette(value);
    return <fieldset className="space-y-4"><legend>Private document presentation</legend><p>Uses the existing A4 PDF renderer for service documents and internal reports. Financial data, price visibility and internal-report warnings remain controlled by each document. This config contains presentation only, never customer records. Use printable English text supported by the existing PDF font.</p>
 <label className="grid gap-1">Document palette<select aria-label="Document palette" className="rounded border border-line bg-white p-3 text-foreground" value={value.palette} onChange={e => onChange({ ...value, palette: e.target.value as DocumentLayout["palette"] })}><option value="classic">Classic navy and orange</option><option value="ocean">Ocean</option><option value="forest">Forest</option></select></label>
 {([["tagline", "Document tagline", 80], ["agencySignature", "Agency signature label", 60], ["customerSignature", "Customer signature label", 60]] as const).map(([key, label, max]) => <label key={key} className="grid gap-1">{label}<input aria-label={label} className="rounded border border-line bg-white p-3 text-foreground" maxLength={max} required={key === "agencySignature" || key === "customerSignature"} value={value[key]} onChange={e => onChange({ ...value, [key]: e.target.value })}/></label>)}
 <figure aria-label="Document layout sample" className="overflow-hidden rounded border border-line bg-white text-slate-800"><div data-document-palette={value.palette} className="p-5" style={{ background: palette.header, color: "white" }}><strong>Company name from company profile</strong><p>{value.tagline}</p></div><div className="space-y-3 p-5"><p className="font-bold">SAMPLE - NOT VALID FOR TRAVEL OR PAYMENT</p><p>Existing document data and price controls</p><div className="grid gap-3 sm:grid-cols-2"><span>{value.agencySignature}</span><span>{value.customerSignature}</span></div><p className="border-t pt-3" style={{ borderColor: palette.line }}>Company name | Page 1 of 1</p></div><figcaption className="border-t border-line p-3 text-sm">Layout sample only. Save the draft and open its PDF sample to verify the actual PDF renderer. Publishing applies this presentation to subsequently generated PDFs.</figcaption></figure>
 </fieldset>;
}
