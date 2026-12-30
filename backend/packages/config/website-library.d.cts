import type {WebsiteContent} from "./website-content.cjs";
export type WebsiteTemplate={id:string;name:string;kind:"page"|"section";content:WebsiteContent};
export const librarySlug:"studio-library";
export function templateName(title:string):string;
export function parseLibrary(value:unknown,parse:(v:unknown)=>WebsiteContent):WebsiteTemplate[];
export function publicContent(value:WebsiteContent):WebsiteContent;
export function applySection(content:WebsiteContent,template:WebsiteTemplate,id:string):WebsiteContent;
