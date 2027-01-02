import {NotFoundException,BadRequestException} from "@nestjs/common";
import {AuthUser} from "../auth/auth.types";
import {requirePermission} from "../auth/record-scope";
import {resourceScope} from "../resources/resource-scope";
import {PrismaService} from "../common/prisma.service";
import {Prisma} from "@prisma/client";
import {parseContent} from "../../../../packages/config/website-content.cjs";
type Db=Pick<PrismaService,"lead"|"customer"|"supplier"|"cmsPage">;
export async function authorizeInternalFile(db:Db,user:AuthUser,descriptor:string,write=false){
 if(typeof descriptor!=="string")throw new NotFoundException();const parts=/^(leads|customers|suppliers):([A-Za-z0-9_-]{1,80}):(q-[a-z0-9-]{1,32})$/.exec(descriptor);if(!parts)throw new NotFoundException();const [,resource,id,fieldId]=parts,permission=resource==="leads"?"lead":resource==="suppliers"?"supplier":"customer";requirePermission(user,permission+".view");if(write)requirePermission(user,permission+".edit");
 const where={id,AND:resourceScope(user,resource)},owner=resource==="leads"?await db.lead.findFirst({where,select:{id:true}}):resource==="suppliers"?await db.supplier.findFirst({where:{...where,deletedAt:null},select:{id:true}}):await db.customer.findFirst({where,select:{id:true}});if(!owner)throw new NotFoundException();
 const page=await db.cmsPage.findUnique({where:{slug:"internal-forms"},select:{status:true,published:true}});if(!page||page.status!=="PUBLISHED"||!page.published)throw new NotFoundException();const field=parseContent(page.published).internalForms?.find(f=>f.resource===resource)?.fields.find(f=>f.id===fieldId);if(!field||field.kind!=="file"||field.adminOnly&&!user.isSuperAdmin)throw new NotFoundException();return {resource,id,fieldId};
}
export async function assertInternalFileUnused(tx:Prisma.TransactionClient,descriptor:string,documentId:string){const parts=/^(leads|customers|suppliers):([A-Za-z0-9_-]{1,80}):(q-[a-z0-9-]{1,32})$/.exec(descriptor);if(!parts)throw new NotFoundException();const [,resource,id,fieldId]=parts;const rows=await tx.$queryRaw<{values:Record<string,unknown>}[]>`SELECT "values" FROM "CustomFieldRecord" WHERE "resource"=${resource} AND "recordId"=${id}`;if(rows[0]?.values[fieldId]===documentId)throw new BadRequestException("Remove the attachment link and save the record before deleting this file");}
