"use client";
import type { InquiryForm, InquiryQuestion } from "../../../backend/packages/config/inquiry-forms.cjs";
import { inquiryFormServices } from "../../../backend/packages/config/inquiry-forms.cjs";
import { ServiceInquiryForm } from "@/components/forms/ServiceInquiryForm";
import { WebsitePreviewFrame } from "./WebsitePreviewFrame";
const control = "mt-1 w-full min-w-0 rounded border border-line bg-white px-3 py-2 text-foreground";
const button = "min-h-11 rounded-lg border border-line px-3 py-2 font-semibold text-zayan-blue disabled:opacity-50";
export function InquiryFormConfiguration({ forms, onChange }: {
    forms?: InquiryForm[];
    onChange: (forms: InquiryForm[] | undefined) => void;
}) {
    const save = (form: InquiryForm) => onChange(inquiryFormServices.flatMap(service => { const entry = service === form.service ? form : forms?.find(f => f.service === service); return entry ? [entry] : []; }));
    return <fieldset className="space-y-4 rounded border border-line p-4"><legend>Service inquiry questions</legend>
 <p className="text-sm text-muted">Add up to four short preference questions per service. Existing contact and travel requirements stay in place. Answers are saved in the existing CRM lead notes, not bookings or financial records. Do not request passports, identity numbers, payment details or uploads here. Changes use the same save, review and publish workflow. Visitors must refresh an outdated form before sending.</p>
 {inquiryFormServices.map(service => {
            const form = forms?.find(f => f.service === service);
            return <fieldset key={service} className="space-y-3 rounded border border-line p-3"><legend>{service} inquiry</legend>
 <label className="flex gap-2"><input type="checkbox" checked={!!form} aria-label={"Enable " + service + " inquiry questions"} onChange={e => { if (e.target.checked)
                save({ service, title: "Additional preferences", questions: [] });
            else
                onChange(forms?.filter(f => f.service !== service).length ? forms.filter(f => f.service !== service) : undefined); }}/>Enable additional questions</label>
 {form && <><label className="block">Section title<input aria-label={service + " inquiry section title"} className={control} value={form.title} maxLength={80} onChange={e => save({ ...form, title: e.target.value })}/></label>
 {form.questions.map((q, index) => {
                        const change = (patch: Partial<InquiryQuestion>) => save({ ...form, questions: form.questions.map((item, i) => i === index ? { ...item, ...patch } : item.showWhen?.questionId===q.id&&(patch.kind!==undefined||patch.options!==undefined||Object.hasOwn(patch,"showWhen"))?{...item,showWhen:undefined}:item) });
                        return <fieldset key={q.id} className="space-y-2 rounded border border-line p-3"><legend>Question {index + 1}</legend>
 <label className="block">Label<input aria-label={service + " question " + (index + 1) + " label"} className={control} maxLength={60} value={q.label} onChange={e => change({ label: e.target.value })}/></label>
 <label className="block">Answer type<select aria-label={service + " question " + (index + 1) + " type"} className={control} value={q.kind} onChange={e => change({ minimum:undefined,maximum:undefined,maxLength:undefined,kind: e.target.value as InquiryQuestion["kind"], options: e.target.value === "select" ? ["Option 1", "Option 2"] : undefined })}><option value="text">Short text</option><option value="select">Dropdown</option><option value="checkbox">Checkbox</option><option value="number">Decimal number (preference only)</option><option value="date">Calendar date</option></select></label>
 {q.kind === "select" && <label className="block">Options, one per line<textarea aria-label={service + " question " + (index + 1) + " options"} className={control} rows={4} value={q.options?.join("\n") ?? ""} onChange={e => change({ options: e.target.value.split("\n") })}/></label>}
 {q.kind==="text"&&<label className="block">Maximum answer length<input aria-label={service+" question "+(index+1)+" maximum length"} className={control} type="number" min={1} max={120} value={q.maxLength??120} onChange={e=>change({maxLength:e.target.value?Number(e.target.value):undefined})}/></label>}
 {(["number","date"].includes(q.kind))&&<div className="grid gap-2 sm:grid-cols-2">{(["minimum","maximum"] as const).map(key=><label key={key}>{key}<input aria-label={service+" question "+(index+1)+" "+key} className={control} type={q.kind==="date"?"date":"text"} inputMode={q.kind==="number"?"decimal":undefined} value={q[key]??""} onChange={e=>change({[key]:e.target.value||undefined})}/></label>)}</div>}
 <label className="block">Display condition<select aria-label={service+" question "+(index+1)+" condition"} className={control} value={q.showWhen?.questionId??""} onChange={e=>{const parent=form.questions.find(item=>item.id===e.target.value);change({showWhen:parent?{questionId:parent.id,equals:parent.kind==="checkbox"?true:parent.options?.[0]??""}:undefined});}}><option value="">Always show</option>{form.questions.slice(0,index).filter(parent=>!parent.showWhen&&(parent.kind==="select"||parent.kind==="checkbox")).map(parent=><option key={parent.id} value={parent.id}>When {parent.label}</option>)}</select></label>
 {q.showWhen&&<label className="block">Matching answer<select aria-label={service+" question "+(index+1)+" matching answer"} className={control} value={String(q.showWhen.equals)} onChange={e=>{const parent=form.questions.find(item=>item.id===q.showWhen!.questionId);change({showWhen:{questionId:q.showWhen!.questionId,equals:parent?.kind==="checkbox"?e.target.value==="true":e.target.value}});}}>{(form.questions.find(parent=>parent.id===q.showWhen?.questionId)?.kind==="checkbox"?[true,false]:form.questions.find(parent=>parent.id===q.showWhen?.questionId)?.options??[]).map(option=><option key={String(option)} value={String(option)}>{typeof option==="boolean"?option?"Checked":"Unchecked":option}</option>)}</select></label>}
 <label className="flex gap-2"><input aria-label={service + " question " + (index + 1) + " required"} type="checkbox" checked={q.required} onChange={e => change({ required: e.target.checked })}/>Required answer</label>
 <div className="flex flex-wrap gap-2"><button className={button} type="button" disabled={index === 0||q.showWhen?.questionId===form.questions[index-1]?.id} onClick={() => { const questions = [...form.questions]; [questions[index - 1], questions[index]] = [questions[index], questions[index - 1]]; save({ ...form, questions }); }}>Move question up</button><button className={button} type="button" onClick={() => save({ ...form, questions: form.questions.filter((_, i) => i !== index).map(item=>item.showWhen?.questionId===q.id?{...item,showWhen:undefined}:item) })}>Remove question</button></div>
 </fieldset>;
                    })}
 <button className={button} type="button" disabled={form.questions.length >= 4} onClick={() => save({ ...form, questions: [...form.questions, { id: "q-" + crypto.randomUUID().slice(0, 8), kind: "text", label: "Preferred arrangement", required: false }] })}>Add {service} question</button>
 <p className="text-sm text-muted">Preview only; sending is disabled. Core fields are shown alongside your questions.</p>
 <WebsitePreviewFrame><section className="bg-zayan-blue p-6 text-white"><ServiceInquiryForm key={JSON.stringify(form)} type={service} submitLabel="Preview only" formOverride={form} preview/></section></WebsitePreviewFrame>
 </>}
 </fieldset>;
        })}
 </fieldset>;
}
