import {scheduledSlot} from "../../../../packages/config/studio-analysis.cjs";
import {workflowExecutionShape} from "../../../../packages/config/studio-builders.cjs";
import {Injectable,OnModuleInit,OnModuleDestroy,Logger} from "@nestjs/common";
import {createHash} from "node:crypto";
import {Prisma} from "@prisma/client";
import {PrismaService} from "../common/prisma.service";
import {CMS_LOCK} from "../website/website-cms.service";
import {resourceScope} from "../resources/resource-scope";
import {StudioBuildersService,studioDefinition,automationPublisher} from "./studio-builders";
import {AuthUser} from "../auth/auth.types";
import {requirePermission} from "../auth/record-scope";
type Cursor={time:string;id:string;day?:string;done?:boolean};
@Injectable()
export class StudioAutomationService implements OnModuleInit,OnModuleDestroy{
 private timer?:ReturnType<typeof setInterval>;private running=false;private logger=new Logger(StudioAutomationService.name);
 constructor(private db:PrismaService){}
 onModuleInit(){if(process.env.STUDIO_AUTOMATION_ENABLED==="false")return;this.timer=setInterval(()=>{void this.tick().catch(()=>this.logger.warn("Automation poll failed; retained cursor will retry."));},60000);this.timer.unref();}
 onModuleDestroy(){if(this.timer)clearInterval(this.timer);}
 async check(user:AuthUser){requirePermission(user,"settings.manage");requirePermission(user,"cms.publish");return this.tick();}
 /** At most 20 atomic candidates per poll, one turn per active plan per round. Failed/drained plans leave this poll; retained cursors resume next poll. */
 async tick(now=new Date()){
  if(this.running)return {processed:0,busy:true,failed:0};this.running=true;let processed=0,failed=0;
  try{const selected=await studioDefinition(this.db);let active=selected.config.workflows.filter(plan=>selected.config.modules?.workflows!==false&&plan.enabled!==false&&plan.trigger&&plan.trigger.kind!=="manual").map(plan=>plan.id);
   while(active.length&&processed<20){const next:string[]=[];for(const id of active){if(processed>=20)break;try{if(await this.one(id,now)){processed++;next.push(id);}}catch{failed++;}}active=next;}
   return {processed,failed,busy:false};
  }finally{this.running=false;}
 }
 private async one(workflowId:string,now:Date){return this.db.$transaction(async tx=>{
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CMS_LOCK})`;const selected=await studioDefinition(tx);const plan=selected.config.workflows.find(w=>w.id===workflowId);if(!selected.version||!selected.publisherId||!selected.publishedAt||selected.config.modules?.workflows===false||!plan?.trigger||plan.enabled===false||plan.trigger.kind==="manual")return false;
  const user=await automationPublisher(tx as PrismaService,selected.publisherId),trigger=plan.trigger,hash=createHash("sha256").update(JSON.stringify({...workflowExecutionShape(plan),trigger})).digest("hex"),key="studio.automation."+hash;
  const old=await tx.systemSetting.findUnique({where:{key},select:{value:true}});let cursor=(old?.value??{time:selected.publishedAt.toISOString(),id:""}) as Cursor;if(typeof cursor.time!=="string"||!Number.isFinite(Date.parse(cursor.time))||typeof cursor.id!=="string"||cursor.id.length>100)throw Error("Invalid automation cursor");
  let leadId:string|undefined,eventKey:string|undefined,at=now,next:Cursor;
  if(trigger.kind==="daily"||trigger.kind==="weekly"||trigger.kind==="monthly"){
   const slot=scheduledSlot(trigger,now);if(now<slot||!old&&slot<selected.publishedAt)return false;const day=slot.toISOString().slice(0,10);if(cursor.day!==day)cursor={time:slot.toISOString(),id:"",day};if(cursor.done)return false;
   const lead=await tx.lead.findFirst({where:{AND:resourceScope(user,"leads"),archivedAt:null,...(plan.assignment==="assigned"?{assignedUserId:{not:null}}:plan.assignment==="unassigned"?{assignedUserId:null}:{}),status:{in:plan.statuses as Prisma.EnumLeadStatusFilter["in"]},...(plan.priorities?.length?{priority:{in:plan.priorities as Prisma.EnumPriorityFilter["in"]}}:{}),createdAt:{lte:slot},id:{gt:cursor.id}},orderBy:{id:"asc"},select:{id:true}});
   if(!lead){await tx.systemSetting.upsert({where:{key},create:{key,value:{...cursor,done:true}},update:{value:{...cursor,done:true}}});return false;}leadId=lead.id;eventKey=trigger.kind+":"+day;at=slot;next={...cursor,id:lead.id};
  }else if(trigger.kind==="lead-created"){
   const time=new Date(cursor.time);const lead=await tx.lead.findFirst({where:{AND:[resourceScope(user,"leads"),{OR:[{createdAt:{gt:time}},{createdAt:time,id:{gt:cursor.id}}]}],archivedAt:null,createdAt:{lte:now}},orderBy:[{createdAt:"asc"},{id:"asc"}],select:{id:true,createdAt:true}});if(!lead)return false;leadId=lead.id;eventKey="created:"+lead.id;at=lead.createdAt;next={time:at.toISOString(),id:lead.id};
  }else{
   const time=new Date(cursor.time),event=await tx.auditLog.findFirst({where:{entity:{in:["lead","Lead"]},action:{in:["STATUS","UPDATE"]},createdAt:{lte:now},OR:[{createdAt:{gt:time}},{createdAt:time,id:{gt:cursor.id}}]},orderBy:[{createdAt:"asc"},{id:"asc"}],select:{id:true,entityId:true,createdAt:true,before:true,after:true}});if(!event)return false;next={time:event.createdAt.toISOString(),id:event.id};const before=event.before as {status?:string}|null,after=event.after as {status?:string}|null;if(after?.status&&before?.status!==after.status&&event.entityId&&await tx.lead.findFirst({where:{id:event.entityId,AND:resourceScope(user,"leads"),archivedAt:null},select:{id:true}})){leadId=event.entityId;eventKey="status:"+event.id;at=event.createdAt;}
  }
  if(leadId&&eventKey)await new StudioBuildersService(tx as PrismaService).executeIn(tx,user,{leadId,workflowId,definitionVersion:selected.version,mode:"run"},{key:eventKey,at});
  await tx.systemSetting.upsert({where:{key},create:{key,value:next as unknown as Prisma.InputJsonValue},update:{value:next as unknown as Prisma.InputJsonValue}});return true;
 },{timeout:20000});}
}
