export type StudioQuery={match?:"all"|"any";filters:{column:string;op:"eq"|"contains"|"gte"|"lte";value:string}[];having?:{column:string;op:"eq"|"contains"|"gte"|"lte";value:string}[];groupBy:string;metrics:{column:string;operation:"sum"|"count"|"min"|"max"}[];sort:string;direction:"asc"|"desc";limit:number};
export type StudioChart={type:"bar"|"line"|"donut";x:string;y:string;dashboard:boolean};
export type StudioTrigger={kind:"manual"|"lead-created"|"lead-status-changed"}|{kind:"daily";hourUtc:number}|{kind:"weekly";hourUtc:number;weekdayUtc:number}|{kind:"monthly";hourUtc:number;dayOfMonth:number};
export const dashboardReports:string[];
export function parseQuery(v:unknown):StudioQuery;
export function parseChart(v:unknown):StudioChart;
export function parseTrigger(v:unknown):StudioTrigger;

export function scheduledSlot(trigger:Extract<StudioTrigger,{kind:"daily"|"weekly"|"monthly"}>,now:Date):Date;
