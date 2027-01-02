export type DashboardBlock="overview"|"balances"|"vouchers"|"previews";
export type ReportPreset={id:string;title:string;report:string;columns:string[];query?:import("./studio-analysis.cjs").StudioQuery;chart?:import("./studio-analysis.cjs").StudioChart};
export type StudioWorkflow={id:string;title:string;statuses:string[];priorities?:string[];enabled?:boolean;assignment?:"any"|"assigned"|"unassigned";trigger?:import("./studio-analysis.cjs").StudioTrigger;steps:{subject:string;days:number;type:"CALL"|"WHATSAPP"|"EMAIL"|"MEETING"|"OTHER"}[]};
export type StudioBuilders={modules?:{workflows:boolean;reports:boolean;dashboardCharts:boolean};dashboard:{order:DashboardBlock[];hidden:DashboardBlock[]};reports:ReportPreset[];workflows:StudioWorkflow[]};
export const studioBuildersSlug:"studio-builders";
export const dashboardBlocks:DashboardBlock[];
export const workflowStatuses:string[];
export const workflowPriorities:string[];
export const defaultStudioBuilders:StudioBuilders;
export function parseStudioBuilders(value:unknown):StudioBuilders;
export function workflowMatches(plan:StudioWorkflow,lead:{status:string;assignedUserId:string|null;priority?:string}):boolean;
export function workflowExecutionShape(plan:StudioWorkflow):Pick<StudioWorkflow,"id"|"statuses"|"steps"|"assignment"|"priorities">;

export function moveWorkflowStep(steps:StudioWorkflow["steps"],from:number,to:number):StudioWorkflow["steps"];

export function moveReportView(reports:ReportPreset[],from:number,to:number):ReportPreset[];
