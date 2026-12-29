import {BadRequestException,ConflictException,ForbiddenException,NotFoundException} from "@nestjs/common";
import {isSerializationConflict} from "../common/serialization-conflict";
import {Prisma} from "@prisma/client";
import {AuthUser,can} from "../auth/auth.types";
import {requirePermission} from "../auth/record-scope";
import {resourceScope} from "../resources/resource-scope";
import {PrismaService} from "../common/prisma.service";
import {AuditService} from "../common/audit.service";
import {CMS_LOCK} from "../website/website-cms.service";
import {parseContent} from "../../../../packages/config/website-content.cjs";
import {type InternalField,internalFormResources,internalFormSlug,visibleInternalFields,validateInternalValues} from "../../../../packages/config/internal-forms.cjs";
type View={title:string;fields:InternalField[];values:Record<string,string|boolean>;version:number;definitionVersion:number|null;canEdit:boolean};
type Row={version:number;definitionVersion:number;values:Record<string,string|boolean>};
export class InternalFieldsService{
 constructor(private db:PrismaService){}
 private async owner(tx:Prisma.TransactionClient,user:AuthUser,resource:string,id:string,write=false){
 if(!internalFormResources.includes(resource as "leads"|"customers")||typeof id!=="string"||!/^[A-Za-z0-9_-]{1,80}$/.test(id))throw new NotFoundException();const permission=resource==="leads"?"lead":"customer";requirePermission(user,permission+".view");if(write)requirePermission(user,permission+".edit");
 const where={id,AND:resourceScope(user,resource)};const exists=resource==="leads"?await tx.lead.findFirst({where,select:{id:true}}):await tx.customer.findFirst({where,select:{id:true}});if(!exists)throw new NotFoundException();
 if(write){if(resource==="leads")await tx.$queryRaw`SELECT id FROM "Lead" WHERE id=${id} FOR SHARE`;else await tx.$queryRaw`SELECT id FROM "Customer" WHERE id=${id} FOR SHARE`;}
 }
 private async definition(tx:Prisma.TransactionClient,resource:string){const row=await tx.cmsPage.findUnique({where:{slug:internalFormSlug},select:{status:true,published:true,publishedVersion:true}});if(!row||row.status!=="PUBLISHED"||!row.published)return null;const form=parseContent(row.published).internalForms?.find(f=>f.resource===resource);return form&&row.publishedVersion?{form,version:row.publishedVersion}:null;}
 private async stored(tx:Prisma.TransactionClient,resource:string,id:string){const rows=await tx.$queryRaw<Row[]>`SELECT "version","definitionVersion","values" FROM "CustomFieldRecord" WHERE "resource"=${resource} AND "recordId"=${id}`;return rows[0];}
 async read(user:AuthUser,resource:string,id:string):Promise<View>{return this.db.$transaction(async tx=>{await this.owner(tx,user,resource,id);const selected=await this.definition(tx,resource);const canEdit=can(user,(resource==="leads"?"lead":"customer")+".edit");if(!selected)return {title:"Custom fields",fields:[],values:{},version:0,definitionVersion:null,canEdit};const fields=visibleInternalFields(selected.form,user.isSuperAdmin),saved=await this.stored(tx,resource,id);return {title:selected.form.title,fields,values:Object.fromEntries(fields.filter(f=>Object.hasOwn(saved?.values??{},f.id)).map(f=>[f.id,saved!.values[f.id]])),version:saved?.version??0,definitionVersion:selected.version,canEdit};},{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});}
 async save(user:AuthUser,resource:string,id:string,raw:unknown){
 if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).some(k=>!["version","definitionVersion","values"].includes(k)))throw new BadRequestException("Invalid custom-field request");const input=raw as {version:number;definitionVersion:number;values:Record<string,unknown>};if(!Number.isSafeInteger(input.version)||input.version<0||!Number.isSafeInteger(input.definitionVersion)||input.definitionVersion<1||!input.values||typeof input.values!=="object"||Array.isArray(input.values)||JSON.stringify(input.values).length>16384)throw new BadRequestException("Bounded custom values and current versions are required");
 try{return await this.db.$transaction(async tx=>{
 await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CMS_LOCK})`;await this.owner(tx,user,resource,id,true);const selected=await this.definition(tx,resource);if(!selected||selected.version!==input.definitionVersion)throw new ConflictException("Custom-field definition changed; reload before saving");
 const fields=visibleInternalFields(selected.form,user.isSuperAdmin);if(Object.keys(input.values).some(key=>!fields.some(f=>f.id===key)))throw new ForbiddenException("A custom field is not writable");const checked=validateInternalValues(fields,input.values);if(!checked.ok)throw new BadRequestException(checked);
 const old=await this.stored(tx,resource,id);if((old?.version??0)!==input.version)throw new ConflictException("Custom values changed; reload before saving");const next={...(old?.values??{})};for(const field of fields)delete next[field.id];Object.assign(next,checked.values);const json=JSON.stringify(next),version=input.version+1;
 await tx.$executeRaw`INSERT INTO "CustomFieldRecord" ("resource","recordId","version","definitionVersion","values","updatedById","updatedAt") VALUES (${resource},${id},${version},${selected.version},${json}::jsonb,${user.id},CURRENT_TIMESTAMP) ON CONFLICT ("resource","recordId") DO UPDATE SET "version"=EXCLUDED."version","definitionVersion"=EXCLUDED."definitionVersion","values"=EXCLUDED."values","updatedById"=EXCLUDED."updatedById","updatedAt"=EXCLUDED."updatedAt"`;
 await new AuditService(this.db).log({userId:user.id,action:"UPDATE_CUSTOM_FIELDS",entity:"CustomFieldRecord",entityId:resource+":"+id,before:{version:input.version},after:{version,definitionVersion:selected.version,fieldIds:fields.map(f=>f.id)},db:tx});return {version,definitionVersion:selected.version};
 },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});}catch(error){if(isSerializationConflict(error))throw new ConflictException("Custom values changed; reload before saving");throw error;}
 }
}
