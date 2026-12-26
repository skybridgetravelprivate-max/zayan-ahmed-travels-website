export type StatementComparison = { ticket: string; currency: string; status: string; statementBuying: string; crmBuying: string; difference: string; statementRows: number; crmRows: number };
export function csvRows(source: string): string[][];
export function compareBspStatement(statementCsv: string, crmCsv: string): StatementComparison[];
export function comparisonCsv(rows: StatementComparison[]): string;
