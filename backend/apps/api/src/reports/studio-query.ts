import {BadRequestException,ConflictException,NotFoundException} from "@nestjs/common";
import {Prisma} from "@prisma/client";
import {PrismaService} from "../common/prisma.service";
import {ReportsService} from "./reports.service";
import {parseContent} from "../../../../packages/config/website-content.cjs";
import type {StudioQuery} from "../../../../packages/config/studio-analysis.cjs";

const scalar=(v:unknown)=>v===null||v===undefined?"":typeof v==="string"||typeof v==="number"||typeof v==="boolean"?String(v):"";
function decimal(v:unknown){const s=scalar(v);if(!/^-?\d{1,30}(\.\d{1,12})?$/.test(s))throw new BadRequestException("Numeric filters and sum metrics require decimal columns");return new Prisma.Decimal(s);}
/** Bounded, complete native report rows only; no SQL, joins or user expressions. */
export function transformReport(input:Record<string,unknown>[],q:StudioQuery){
 if(input.length>5000)throw new BadRequestException("Saved query exceeds 5000 source rows; narrow native filters");
 const keys=new Set(input.flatMap(r=>Object.keys(r)));const column=(k:string)=>{if(input.length&&!keys.has(k))throw new BadRequestException("Saved query column is not present in this report");};
 q.filters.forEach(f=>column(f.column));if(q.groupBy)column(q.groupBy);q.metrics.forEach(m=>column(m.column));
 let rows=input.filter(row=>{const matches=(f:StudioQuery["filters"][number])=>{const value=scalar(row[f.column]);return f.op==="eq"?value===f.value:f.op==="contains"?value.toLocaleLowerCase("en-US").includes(f.value.toLocaleLowerCase("en-US")):f.op==="gte"?decimal(value).gte(decimal(f.value)):decimal(value).lte(decimal(f.value));};return !q.filters.length||(q.match==="any"?q.filters.some(matches):q.filters.every(matches));});const matched=rows.length;
 if(q.groupBy){const groups=new Map<string,Record<string,unknown>>();for(const row of rows){const group=scalar(row[q.groupBy]);if(group.length>200)throw new BadRequestException("Group labels exceed 200 characters");let output=groups.get(group);if(!output){if(groups.size>=200)throw new BadRequestException("Saved query exceeds 200 groups; narrow filters");output={group};for(const m of q.metrics)if(m.operation==="sum"||m.operation==="count")output[m.operation+"_"+m.column]="0";groups.set(group,output);}for(const m of q.metrics){const k=m.operation+"_"+m.column;const value=m.operation==="count"?new Prisma.Decimal(1):decimal(row[m.column]);if(m.operation==="min"||m.operation==="max"){const prior=output[k]===undefined?value:new Prisma.Decimal(String(output[k]));output[k]=(m.operation==="min"?Prisma.Decimal.min(prior,value):Prisma.Decimal.max(prior,value)).toFixed();}else output[k]=new Prisma.Decimal(String(output[k])).plus(value).toFixed();}}rows=[...groups.values()];}
 if(q.sort){if(rows.length&&!rows.every(r=>Object.hasOwn(r,q.sort)))throw new BadRequestException("Sort column is not in query output");rows=[...rows].sort((a,b)=>{const x=scalar(a[q.sort]),y=scalar(b[q.sort]),numeric=/^-?\d{1,30}(\.\d{1,12})?$/;const order=numeric.test(x)&&numeric.test(y)?decimal(x).cmp(decimal(y)):x.localeCompare(y,"en-US");return q.direction==="asc"?order:-order;});}
 return {rows:rows.slice(0,q.limit),sourceRows:input.length,matchedRows:matched,outputRows:rows.length,truncated:rows.length>q.limit};
}
export async function runStudioQuery(db:PrismaService,reports:ReportsService,id:string,query:Record<string,string>){
 if(!/^r-[a-z0-9-]{1,32}$/.test(id))throw new NotFoundException();
 const {definitionVersion,...nativeQuery}=query;if(definitionVersion!==undefined&&(typeof definitionVersion!=="string"||!/^[1-9]\d{0,15}$/.test(definitionVersion)||!Number.isSafeInteger(Number(definitionVersion))))throw new BadRequestException("Use a valid saved query definition version");
 const page=await db.cmsPage.findUnique({where:{slug:"studio-builders"},select:{status:true,published:true,publishedVersion:true}});
 const preset=page?.status==="PUBLISHED"&&page.published?parseContent(page.published).studioBuilders?.reports.find(r=>r.id===id):undefined;if(!preset)throw new NotFoundException();if(definitionVersion!==undefined&&Number(definitionVersion)!==page!.publishedVersion)throw new ConflictException("Saved query definition changed. Run the saved query again before exporting.");
 const native=await reports.run(preset.report,{...nativeQuery,format:"csv",page:"1",pageSize:"5000"});if(native.total>5000)throw new BadRequestException("Saved query exceeds 5000 source rows; narrow native filters");
 const transformed=transformReport(native.rows,preset.query??{filters:[],groupBy:"",metrics:[],sort:"",direction:"asc",limit:500});
 if(preset.chart&&transformed.rows.length&&transformed.rows.some(row=>!Object.hasOwn(row,preset.chart!.x)||!Object.hasOwn(row,preset.chart!.y)))throw new BadRequestException("Chart axes are not in saved query output");
 if(preset.chart)for(const row of transformed.rows){const value=decimal(row[preset.chart.y]);if(preset.chart.type==="donut"&&value.lt(0))throw new BadRequestException("Donut charts require nonnegative values; use a bar or line chart for signed amounts");}
 return {...transformed,title:preset.title,definitionVersion:page!.publishedVersion,chart:preset.chart??null,nativeTotals:native.totals,basis:"Derived from complete authorized native report rows. Native totals are before saved-query filtering/grouping. No posting or revaluation."};
}
