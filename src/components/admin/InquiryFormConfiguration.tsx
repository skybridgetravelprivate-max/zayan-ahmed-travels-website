"use client";
import {QuestionFields} from "./QuestionFields";
import type { InquiryForm } from "../../../backend/packages/config/inquiry-forms.cjs";
import { inquiryFormServices } from "../../../backend/packages/config/inquiry-forms.cjs";
import { ServiceInquiryForm } from "@/components/forms/ServiceInquiryForm";
import { WebsitePreviewFrame } from "./WebsitePreviewFrame";
const control = "mt-1 w-full min-w-0 rounded border border-line bg-white px-3 py-2 text-foreground";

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
 <QuestionFields service={service} questions={form.questions} onChange={questions=>save({...form,questions})}/>
 <p className="text-sm text-muted">Preview only; sending is disabled. Core fields are shown alongside your questions.</p>
 <WebsitePreviewFrame><section className="bg-zayan-blue p-6 text-white"><ServiceInquiryForm key={JSON.stringify(form)} type={service} submitLabel="Preview only" formOverride={form} preview/></section></WebsitePreviewFrame>
 </>}
 </fieldset>;
        })}
 </fieldset>;
}
