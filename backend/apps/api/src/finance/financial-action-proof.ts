import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { AuthUser } from "../auth/auth.types";
import { canonical, journalShape } from "./supplier-foreign-source";
import { submissionId } from "../common/submission-id";

export const financialDigest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
export function financialAuthority(user: AuthUser, write = false) {
  if (!user.isSuperAdmin) throw new ForbiddenException("Global finance access required");
  if (write && [process.env.BUSINESS_WRITES_DISABLED, process.env.RECEIPT_WRITES_DISABLED].some(v => v && v !== "false")) throw new ServiceUnavailableException("Financial writes are temporarily disabled");
}
export const actionId = (user: AuthUser, action: string, key: unknown) => "fac_" + submissionId(action, [user.id], key).split(":")[1];
export function financialObject(value: unknown, keys: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) throw new BadRequestException("Invalid reviewed financial fields");
  return value as Record<string, unknown>;
}
export type ActionJournal = { id: string; date: string; kind: string; module: string | null; sourceId: string | null; branchId: string | null; lines: string[] };
export function actionJournal(journal: Prisma.JournalEntryGetPayload<{ include: { lines: true } }>): ActionJournal {
  return { id: journal.id, date: journal.date.toISOString(), kind: journal.kind, module: journal.module, sourceId: journal.sourceId, branchId: journal.branchId, lines: journalShape(journal.lines) };
}
export type FinancialAction = { version: 1; action: "SUPPLIER_CREDIT_RECEIPT" | "CANCEL_PARTIAL_INVOICE"; fingerprint: string; requestHash: string; branchId: string; date: string; reference: string; amountPKR: string; reason: string; method: string; journals: ActionJournal[]; evidence: Prisma.InputJsonObject };
export async function readFinancialAction(tx: Prisma.TransactionClient, id: string) {
  const record = await tx.auditLog.findUnique({ where: { id } });
  if (!record || record.entity !== "FinanceAction") throw new NotFoundException("Financial action is not confirmed");
  const data = record.after as unknown as FinancialAction;
  const fail = () => { throw new ConflictException("Saved financial action requires accounting review"); };
  if (!data || data.version !== 1 || !["SUPPLIER_CREDIT_RECEIPT", "CANCEL_PARTIAL_INVOICE"].includes(data.action) || record.action !== data.action || !data.journals?.length || data.journals.length > 250) return fail();
  const { fingerprint, ...proof } = data;
  if (fingerprint !== financialDigest(proof) || new Set(data.journals.map(j => j.id)).size !== data.journals.length) return fail();
  const journals = await tx.journalEntry.findMany({ where: { id: { in: data.journals.map(j => j.id) } }, include: { lines: true } });
  if (journals.length !== data.journals.length) return fail();
  for (const expected of data.journals) {
    const journal = journals.find(j => j.id === expected.id)!;
    if (journal.status !== "POSTED" || canonical(actionJournal(journal)) !== canonical(expected) || !journal.lines.reduce((s,l) => s.plus(l.debit).minus(l.credit), new Prisma.Decimal(0)).isZero()) return fail();
  }
  if (data.action === "CANCEL_PARTIAL_INVOICE") {
    const originals = data.evidence.originalJournals as unknown as ActionJournal[];
    if (!Array.isArray(originals) || !originals.length || originals.length > 50 || new Set(originals.map(j => j.id)).size !== originals.length) return fail();
    const persisted = await tx.journalEntry.findMany({ where: { id: { in: originals.map(j => j.id) } }, include: { lines: true } });
    if (persisted.length !== originals.length || originals.some(expected => { const j = persisted.find(row => row.id === expected.id); return !j || j.status !== "POSTED" || canonical(actionJournal(j)) !== canonical(expected); })) return fail();
  }
  return { record, data };
}
export function financialActionDisplay(id: string, data: FinancialAction) {
  return { id, action: data.action, reference: data.reference, branchId: data.branchId, date: data.date, reason: data.reason, method: data.method, amountPKR: data.amountPKR, evidence: data.evidence };
}
export async function financialActionHistory(tx: Pick<Prisma.TransactionClient, "auditLog">, action: FinancialAction["action"], pageInput?: string) {
  const page = Number(pageInput ?? 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new BadRequestException("Choose a valid history page");
  const where = { entity: "FinanceAction", action };
  const total = await tx.auditLog.count({ where });
  const records = await tx.auditLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * 25, take: 25 });
  const rows = records.map(record => { const d = record.after as unknown as FinancialAction; return { id: record.id, reference: d.reference, date: d.date, amountPKR: d.amountPKR, method: d.method }; });
  return { rows, total, page, pageSize: 25 };
}
