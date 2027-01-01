"use strict";
const dashboardReports=["trial-balance","voucher-activity","daily-sale","daily-cash-flow","daily-bank-flow","upcoming-flights","nearby-transport"];
function object(v,keys){if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))throw Error("Unexpected query or trigger setting");return v;}
function key(v){if(typeof v!=="string"||!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(v)||["constructor","prototype"].includes(v))throw Error("Use an existing report column key");return v;}
function parseFilters(value,integerDigits){
 if(!Array.isArray(value)||value.length>8)throw Error("Use at most eight report conditions");
 return value.map(f=>{object(f,["column","op","value"]);if(!["eq","contains","gte","lte"].includes(f.op)||typeof f.value!=="string"||f.value.length>120||/[<>\u0000-\u001f]/.test(f.value))throw Error("Invalid report filter");if(["gte","lte"].includes(f.op)&&!new RegExp("^-?\\d{1,"+integerDigits+"}(\\.\\d{1,12})?$").test(f.value))throw Error("Numeric filters require bounded decimal values");return {column:key(f.column),op:f.op,value:f.value};});
}
function parseQuery(v){
 if(v&&v.match!==undefined&&!["all","any"].includes(v.match))throw Error("Choose all or any filter matching");object(v,["filters","groupBy","metrics","sort","direction","limit","match","having"]);if(!Array.isArray(v.metrics)||v.metrics.length>4||!Number.isInteger(v.limit)||v.limit<1||v.limit>500||!["asc","desc"].includes(v.direction))throw Error("Use bounded query controls");
 const filters=parseFilters(v.filters,30),metrics=v.metrics.map(m=>{object(m,["column","operation"]);if(!["sum","count","min","max"].includes(m.operation))throw Error("Use sum, count, min or max");return {column:key(m.column),operation:m.operation};});if(new Set(metrics.map(m=>m.operation+"_"+m.column)).size!==metrics.length)throw Error("Duplicate metric");const groupBy=v.groupBy===""?"":key(v.groupBy);if(!!groupBy!==!!metrics.length)throw Error("Grouping requires one or more metrics");
 const having=v.having===undefined?undefined:parseFilters(v.having,34);if(having!==undefined){if(!groupBy)throw Error("Grouped output conditions require grouping");const columns=new Set(["group",...metrics.map(m=>m.operation+"_"+m.column)]);if(having.some(f=>!columns.has(f.column)))throw Error("Use a grouped output column for output conditions");}
 return {filters,...(v.match===undefined?{}:{match:v.match}),groupBy,metrics,...(having===undefined?{}:{having}),sort:v.sort===""?"":key(v.sort),direction:v.direction,limit:v.limit};
}
function parseChart(v){object(v,["type","x","y","dashboard"]);if(!["bar","line","donut"].includes(v.type)||typeof v.dashboard!=="boolean")throw Error("Choose an approved chart type");return {type:v.type,x:key(v.x),y:key(v.y),dashboard:v.dashboard};}
function parseTrigger(v){object(v,["kind","hourUtc"]);if(!["manual","lead-created","lead-status-changed","daily"].includes(v.kind)||v.kind==="daily"&&(!Number.isInteger(v.hourUtc)||v.hourUtc<0||v.hourUtc>23)||v.kind!=="daily"&&v.hourUtc!==undefined)throw Error("Choose a manual, lead event or daily UTC trigger");return v.kind==="daily"?{kind:v.kind,hourUtc:v.hourUtc}:{kind:v.kind};}
module.exports={dashboardReports,parseQuery,parseChart,parseTrigger};
