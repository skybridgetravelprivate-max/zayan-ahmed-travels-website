import type {WebsiteContent} from "../../backend/packages/config/website-content.cjs";
export const draftFileLimit:number;
export const draftHistoryLimit:number;
export type DraftHistory={past:WebsiteContent[];present:WebsiteContent;future:WebsiteContent[]};
export function createDraftHistory(present:WebsiteContent):DraftHistory;
export function editDraftHistory(history:DraftHistory,next:WebsiteContent):DraftHistory;
export function moveDraftHistory(history:DraftHistory,direction:"undo"|"redo"):DraftHistory;
export function exportWebsiteDraft(content:WebsiteContent,slug:string):string;
export function importWebsiteDraft(text:string,slug:string):WebsiteContent;
