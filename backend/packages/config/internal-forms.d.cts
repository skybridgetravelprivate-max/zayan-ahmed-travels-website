import type {InquiryQuestion} from "./inquiry-forms.cjs";
export type InternalField=InquiryQuestion&{adminOnly?:boolean};
export type InternalForm={resource:"leads"|"customers";title:string;fields:InternalField[]};
export const internalFormSlug:"internal-forms";
export const internalFormResources:InternalForm["resource"][];
export function parseInternalForms(value:unknown):InternalForm[];
export function visibleInternalFields(form:InternalForm,isAdmin:boolean):InternalField[];
export function validateInternalValues(fields:InternalField[],values:unknown):{ok:true;values:Record<string,string|boolean>}|{ok:false;status:number;error:string;fields?:Record<string,string>};
