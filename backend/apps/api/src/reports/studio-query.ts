import {BadRequestException,ConflictException,NotFoundException} from "@nestjs/common";
import {Prisma} from "@prisma/client";
import {PrismaService} from "../common/prisma.service";
import {ReportsService} from "./reports.service";
import {parseContent} from "../../../../packages/config/website-content.cjs";
import type {StudioQuery} from "../../../../packages/config/studio-analysis.cjs";

const scalar=(v:unknown)=>v===null||v===undefined?"":typeof v==="string"||typeof v==="number"||typeof v==="boolean"?String(v):"";
// 5,000 bounded inputs (30 integer + 12 fractional digits) need at most 46
// significant digits in a sum. Keep this context private to derived reports.
const QueryDecimal=Prisma.Decimal.clone({precision:50});
const sourceNumber=/^-?\d{1,30}(\.\d{1,12})?$/,outputNumber=/^-?\d{1,34}(\.\d{1,12})?$/;
function decimal(v:unknown,output=false){const s=scalar(v);if(!(output?outputNumber:sourceNumber).test(s))throw new BadRequestException("Numeric filters, metrics and charts require bounded decimal columns");return new QueryDecimal(s);}
function matchesFilter(row:Record<string,unknown>,f:StudioQuery["filters"][number],output=false){const value=scalar(row[f.column]);if(f.op==="eq"||f.op==="neq")return f.op==="eq"?value===f.value:value!==f.value;if(f.op==="contains"||f.op==="notContains"){const matches=value.toLocaleLowerCase("en-US").includes(f.value.toLocaleLowerCase("en-US"));return f.op==="contains"?matches:!matches;}const comparison=decimal(value,output).cmp(decimal(f.value,output));switch(f.op){case "gte":return comparison>=0;case "gt":return comparison>0;case "lte":return comparison<=0;case "lt":return comparison<0;default:throw new BadRequestException("Choose an approved report condition operator");}}

/** Bounded, complete native report rows only; no SQL, joins or user expressions. */
export function transformReport(input:Record<string,unknown>[],q:StudioQuery){
 if(input.length>5000)throw new BadRequestException("Saved query exceeds 5000 source rows; narrow native filters");
 const keys=new Set(input.flatMap(r=>Object.keys(r)));const column=(k:string)=>{if(input.length&&!keys.has(k))throw new BadRequestException("Saved query column is not present in this report");};
 q.filters.forEach(f=>column(f.column));if(q.groupBy)column(q.groupBy);q.metrics.forEach(m=>column(m.column));
 let rows=input.filter(row=>!q.filters.length||(q.match==="any"?q.filters.some(f=>matchesFilter(row,f)):q.filters.every(f=>matchesFilter(row,f))));const matched=rows.length;
 if(q.groupBy){const groups=new Map<string,Record<string,unknown>>();for(const row of rows){const group=scalar(row[q.groupBy]);if(group.length>200)throw new BadRequestException("Group labels exceed 200 characters");let output=groups.get(group);if(!output){if(groups.size>=200)throw new BadRequestException("Saved query exceeds 200 groups; narrow filters");output={group};for(const m of q.metrics)if(m.operation==="sum"||m.operation==="count")output[m.operation+"_"+m.column]="0";groups.set(group,output);}for(const m of q.metrics){const k=m.operation+"_"+m.column;const value=m.operation==="count"?new QueryDecimal(1):decimal(row[m.column]);if(m.operation==="min"||m.operation==="max"){const prior=output[k]===undefined?value:new QueryDecimal(String(output[k]));output[k]=(m.operation==="min"?QueryDecimal.min(prior,value):QueryDecimal.max(prior,value)).toFixed();}else output[k]=new QueryDecimal(String(output[k])).plus(value).toFixed();}}rows=[...groups.values()];}
 const groupedRows=rows.length;
 if(q.having!==undefined){if(!q.groupBy)throw new BadRequestException("Grouped output conditions require grouping");const columns=new Set(["group",...q.metrics.map(m=>m.operation+"_"+m.column)]);if(q.having.some(f=>!columns.has(f.column)))throw new BadRequestException("Grouped output condition column is not in query output");rows=rows.filter(row=>q.having!.every(f=>matchesFilter(row,f,true)));}
 if(q.sort){if(rows.length&&!rows.every(r=>Object.hasOwn(r,q.sort)))throw new BadRequestException("Sort column is not in query output");rows=[...rows].sort((a,b)=>{const x=scalar(a[q.sort]),y=scalar(b[q.sort]);const numeric=q.groupBy?outputNumber:sourceNumber,order=numeric.test(x)&&numeric.test(y)?decimal(x,!!q.groupBy).cmp(decimal(y,!!q.groupBy)):x.localeCompare(y,"en-US");return q.direction==="asc"?order:-order;});}
 return {rows:rows.slice(0,q.limit),sourceRows:input.length,matchedRows:matched,...(q.having===undefined?{}:{groupedRows}),outputRows:rows.length,truncated:rows.length>q.limit};
}
export async function runStudioQuery(db:PrismaService,reports:ReportsService,id:string,query:Record<string,string>){
 if(!/^r-[a-z0-9-]{1,32}$/.test(id))throw new NotFoundException();
 const {definitionVersion,...nativeQuery}=query;if(definitionVersion!==undefined&&(typeof definitionVersion!=="string"||!/^[1-9]\d{0,15}$/.test(definitionVersion)||!Number.isSafeInteger(Number(definitionVersion))))throw new BadRequestException("Use a valid saved query definition version");
 const page=await db.cmsPage.findUnique({where:{slug:"studio-builders"},select:{status:true,published:true,publishedVersion:true}});
 const config=page?.status==="PUBLISHED"&&page.published?parseContent(page.published).studioBuilders:undefined,preset=config?.modules?.reports===false?undefined:config?.reports.find(r=>r.id===id);if(!preset)throw new NotFoundException();if(definitionVersion!==undefined&&Number(definitionVersion)!==page!.publishedVersion)throw new ConflictException("Saved query definition changed. Run the saved query again before exporting.");
 const native=await reports.run(preset.report,{...nativeQuery,format:"csv",page:"1",pageSize:"5000"});if(native.total>5000)throw new BadRequestException("Saved query exceeds 5000 source rows; narrow native filters");
 const transformed=transformReport(native.rows,preset.query??{filters:[],groupBy:"",metrics:[],sort:"",direction:"asc",limit:500});
 if(preset.chart&&transformed.rows.length&&transformed.rows.some(row=>!Object.hasOwn(row,preset.chart!.x)||!Object.hasOwn(row,preset.chart!.y)))throw new BadRequestException("Chart axes are not in saved query output");
 if(preset.chart)for(const row of transformed.rows){const value=decimal(row[preset.chart.y],!!preset.query?.groupBy);if(preset.chart.type==="donut"&&value.lt(0))throw new BadRequestException("Donut charts require nonnegative values; use a bar or line chart for signed amounts");}
 return {...transformed,title:preset.title,definitionVersion:page!.publishedVersion,chart:preset.chart??null,nativeTotals:native.totals,basis:"Derived from complete authorized native report rows. Native totals are before saved-query filtering/grouping. No posting or revaluation."};
}
