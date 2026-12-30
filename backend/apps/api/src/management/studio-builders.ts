import {BadRequestException,ConflictException,ForbiddenException,NotFoundException} from "@nestjs/common";
import {createHash} from "node:crypto";
import {AuthUser,can} from "../auth/auth.types";
import {requirePermission} from "../auth/record-scope";
import {PrismaService} from "../common/prisma.service";
import {AuditService} from "../common/audit.service";
import {SequenceService} from "../common/sequence.service";
import {ResourcesService} from "../resources/resources.service";
import {resourceScope} from "../resources/resource-scope";
import {lockFollowUpLeads} from "../crm/follow-up-state";
import {CMS_LOCK} from "../website/website-cms.service";
import {parseContent} from "../../../../packages/config/website-content.cjs";
import {defaultStudioBuilders,studioBuildersSlug} from "../../../../packages/config/studio-builders.cjs";
type DefinitionDb=Pick<PrismaService,"cmsPage">;
async function definition(db:DefinitionDb){const page=await db.cmsPage.findUnique({where:{slug:studioBuildersSlug},select:{status:true,published:true,publishedVersion:true}});if(!page||page.status!=="PUBLISHED"||!page.published)return {config:defaultStudioBuilders,version:null};return {config:parseContent(page.published).studioBuilders??defaultStudioBuilders,version:page.publishedVersion};}
function authority(user:AuthUser){for(const permission of ["lead.view","lead.edit","followup.view","followup.create"])requirePermission(user,permission);}
function recordId(id:unknown):id is string{return typeof id==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(id);}
export class StudioBuildersService{
 constructor(private db:PrismaService){}
 async read(user:AuthUser){if(!can(user,"dashboard.view")&&!can(user,"report.view")&&!can(user,"lead.view"))throw new ForbiddenException();const {config,version}=await definition(this.db);return {version,dashboard:can(user,"dashboard.view")?config.dashboard:defaultStudioBuilders.dashboard,reports:user.isSuperAdmin&&can(user,"report.view")?config.reports:[],workflows:["lead.view","lead.edit","followup.view","followup.create"].every(p=>can(user,p))?config.workflows:[]};}
 async history(user:AuthUser,leadId:string){authority(user);if(!recordId(leadId)||!await this.db.lead.findFirst({where:{id:leadId,AND:resourceScope(user,"leads"),archivedAt:null},select:{id:true}}))throw new NotFoundException();return this.db.auditLog.findMany({where:{entity:"StudioWorkflow",entityId:leadId,action:"RUN_STUDIO_WORKFLOW"},orderBy:{createdAt:"desc"},take:20,select:{createdAt:true,after:true}});}
 async execute(user:AuthUser,raw:unknown){authority(user);if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).some(k=>!["leadId","workflowId","definitionVersion","mode"].includes(k)))throw new BadRequestException("Invalid workflow request");const input=raw as {leadId:string;workflowId:string;definitionVersion:number;mode:string};if(!recordId(input.leadId)||!/^w-[a-z0-9-]{1,32}$/.test(input.workflowId??"")||!Number.isSafeInteger(input.definitionVersion)||!["preview","run"].includes(input.mode))throw new BadRequestException("Choose a current workflow and saved lead");return this.db.$transaction(async tx=>{
 await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CMS_LOCK})`;const selected=await definition(tx);if(selected.version!==input.definitionVersion||!selected.version)throw new ConflictException("Workflow definition changed; reload before running");const plan=selected.config.workflows.find(w=>w.id===input.workflowId);if(!plan)throw new NotFoundException();const where={id:input.leadId,AND:resourceScope(user,"leads"),archivedAt:null};if(!await tx.lead.findFirst({where,select:{id:true}}))throw new NotFoundException();await lockFollowUpLeads(tx,[input.leadId]);const lead=await tx.lead.findFirst({where,select:{id:true,status:true,assignedUserId:true}});if(!lead)throw new NotFoundException();
 const id="sw_"+createHash("sha256").update(JSON.stringify([lead.id,{id:plan.id,statuses:[...plan.statuses].sort(),steps:plan.steps}])).digest("hex");const prior=await tx.auditLog.findUnique({where:{id},select:{after:true}});if(prior)return {matched:true,duplicate:true,result:prior.after};const matched=plan.statuses.includes(lead.status),now=new Date(),steps=plan.steps.map(step=>({...step,dueAt:new Date(+now+step.days*86400000).toISOString()}));if(input.mode==="preview"||!matched)return {matched,preview:true,steps:matched?steps:[]};
 const db=tx as PrismaService,writer=new ResourcesService(db,new SequenceService(db),new AuditService(db)),ids:string[]=[];for(const step of steps){const row=await writer.create("follow-ups",user,{leadId:lead.id,subject:step.subject,dueAt:step.dueAt,type:step.type,...(lead.assignedUserId?{assignedUserId:lead.assignedUserId}:{})});ids.push(String(row.id));}const result={workflowId:plan.id,title:plan.title,definitionVersion:selected.version,followUpIds:ids};await new AuditService(db).log({id,userId:user.id,action:"RUN_STUDIO_WORKFLOW",entity:"StudioWorkflow",entityId:lead.id,after:result,db});return {matched:true,duplicate:false,result};
 },{timeout:15000});}
}
