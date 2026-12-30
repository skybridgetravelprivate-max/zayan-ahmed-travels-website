import {BadRequestException,ForbiddenException,NotFoundException} from "@nestjs/common";
import {Prisma} from "@prisma/client";
import {PrismaService} from "../common/prisma.service";
import {AuthUser,can} from "../auth/auth.types";
import {parseContent,mediaIds} from "../../../../packages/config/website-content.cjs";
const privateSlugs=["document-layout","internal-forms","studio-builders","studio-library"];
function references(value:unknown,id:string){if(!value)return false;return mediaIds(parseContent(value)).includes(id);}
/** Same conservative retention candidates as removal, classified without returning content. */
export async function websiteMediaUsage(db:PrismaService,user:AuthUser,id:string){
 if(!can(user,"cms.view"))throw new ForbiddenException();
 if(!/^[A-Za-z0-9_-]{1,80}$/.test(id))throw new NotFoundException();
 return db.$transaction(async tx=>{
  if(!await tx.cmsMedia.findUnique({where:{id},select:{id:true}}))throw new NotFoundException();
  const pattern="%/api/public/website/media/"+id+"%",privateAccess=can(user,"settings.manage");
  const [size]=await tx.$queryRaw<{bytes:bigint}[]>(Prisma.sql`WITH pages AS (SELECT coalesce(octet_length(draft::text),0)+coalesce(octet_length(published::text),0) AS bytes FROM "CmsPage" WHERE (${privateAccess} OR slug NOT IN (${Prisma.join(privateSlugs)})) AND (draft::text LIKE ${pattern} OR published::text LIKE ${pattern}) ORDER BY slug LIMIT 501), revisions AS (SELECT octet_length(r.content::text) AS bytes FROM "CmsPageRevision" r JOIN "CmsPage" p ON p.id=r."pageId" WHERE (${privateAccess} OR p.slug NOT IN (${Prisma.join(privateSlugs)})) AND r.content::text LIKE ${pattern} ORDER BY p.slug,r.version LIMIT 5001) SELECT coalesce((SELECT sum(bytes) FROM pages),0)+coalesce((SELECT sum(bytes) FROM revisions),0) AS bytes`);
  if(Number(size.bytes)>8388608)throw new BadRequestException("Usage exceeds the 8 MB detailed-view budget; review individual page revision history");
  const pages=await tx.$queryRaw<{id:string;slug:string;draft:unknown;published:unknown;status:string}[]>(Prisma.sql`SELECT id,slug,draft,published,status FROM "CmsPage" WHERE (${privateAccess} OR slug NOT IN (${Prisma.join(privateSlugs)})) AND (draft::text LIKE ${pattern} OR published::text LIKE ${pattern}) ORDER BY slug LIMIT 501`);
  const revisions=await tx.$queryRaw<{pageId:string;slug:string;content:unknown}[]>(Prisma.sql`SELECT r."pageId",p.slug,r.content FROM "CmsPageRevision" r JOIN "CmsPage" p ON p.id=r."pageId" WHERE (${privateAccess} OR p.slug NOT IN (${Prisma.join(privateSlugs)})) AND r.content::text LIKE ${pattern} ORDER BY p.slug,r.version LIMIT 5001`);
  if(pages.length>500||revisions.length>5000)throw new BadRequestException("Usage exceeds the detailed-view limit; review the page revision history");
  const result=new Map<string,{slug:string;draft:boolean;published:boolean;revisions:number;otherRetentions:number}>();const entry=(slug:string)=>{let row=result.get(slug);if(!row){row={slug,draft:false,published:false,revisions:0,otherRetentions:0};result.set(slug,row);}return row;};
  for(const page of pages){const row=entry(page.slug);for(const key of ["draft","published"] as const){try{if(references(page[key],id))row[key]=key==="draft"||page.status==="PUBLISHED";}catch{row.otherRetentions++;}}if(!row.draft&&!row.published&&!row.otherRetentions)row.otherRetentions++;}
  for(const revision of revisions){const row=entry(revision.slug);try{if(references(revision.content,id))row.revisions++;else row.otherRetentions++;}catch{row.otherRetentions++;}}
  if(result.size>500)throw new BadRequestException("Usage exceeds the detailed-view limit; review the page revision history");
  return {pages:[...result.values()].sort((a,b)=>a.slug.localeCompare(b.slug)),basis:"Current draft/live image references and retained revision references. Other retained text or unparsed historical content can also prevent removal. Private settings references require settings.manage."};
 },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,timeout:15000});
}
