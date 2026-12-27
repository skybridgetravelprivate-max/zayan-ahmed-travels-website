import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import type { AuthUser } from "../auth/auth.types";

export async function manualVoucherHistory(db: PrismaService, user: AuthUser, q: Record<string, string>) {
  if (!user.isSuperAdmin) throw new ForbiddenException("Global voucher history requires Super Admin access");
  if (!q || typeof q !== "object" || Array.isArray(q) || Object.values(q).some(value => typeof value !== "string")) throw new BadRequestException("Use single text voucher filters");
  if (Object.keys(q).some(key => !["type", "q", "from", "to", "page"].includes(key))) throw new BadRequestException("Unsupported voucher history filter");
  const type = q.type || "ALL", term = (q.q || "").trim();
  if (!["ALL", "JOURNAL", "CASH", "BANK", "LEGACY"].includes(type) || term.length > 100 || /[\u0000-\u001f\u007f]/.test(term) || !/^[1-9]\d{0,5}$/.test(q.page || "1")) throw new BadRequestException("Invalid voucher history filter");
  let until: Date | undefined;
  if (q.from || q.to) {
    for (const value of [q.from, q.to]) if (!value || value.startsWith("0000") || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new BadRequestException("Select both valid voucher dates");
    until = new Date(q.to + "T00:00:00Z"); until.setUTCDate(until.getUTCDate() + 1);
    const days = (until.getTime() - Date.parse(q.from + "T00:00:00Z")) / 86400000;
    if (days < 1 || days > 366 || until.getUTCFullYear() > 9999) throw new BadRequestException("Select a voucher history window of 1–366 UTC days");
  }
  const page = Number(q.page || 1), pageSize = 25;
  const typeExpr = Prisma.sql`CASE WHEN a.after->>'voucherType' IN ('JOURNAL','CASH','BANK') THEN a.after->>'voucherType' ELSE 'LEGACY' END`;
  const base = Prisma.sql`FROM "JournalEntry" j JOIN "AuditLog" a ON a.id=j.id AND a."entityId"=j.id AND a.entity='journalEntry' AND a.action='SUBMIT_VOUCHER' WHERE j.kind='MANUAL' AND j.status IN ('POSTED','REVERSED') AND (${type}='ALL' OR ${typeExpr}=${type}) AND (${term}='' OR strpos(lower(j."entryNumber"),lower(${term}))>0 OR strpos(lower(COALESCE(j.memo,'')),lower(${term}))>0) ${until ? Prisma.sql`AND j.date >= ${new Date(q.from + "T00:00:00Z")} AND j.date < ${until}` : Prisma.empty}`;
  return db.$transaction(async tx => {
    const [count] = await tx.$queryRaw<{ total: bigint }[]>(Prisma.sql`SELECT COUNT(*) AS total ${base}`);
    const total = Number(count.total); if (!Number.isSafeInteger(total)) throw new BadRequestException("Voucher history is too large");
    const rows = await tx.$queryRaw<{ id: string; entryNumber: string; date: Date; memo: string; status: string; voucherType: string }[]>(Prisma.sql`SELECT j.id,j."entryNumber",j.date,COALESCE(j.memo,'') AS memo,j.status::text AS status,${typeExpr} AS "voucherType" ${base} ORDER BY j.date DESC,j.id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);
    const totals = rows.length ? await tx.journalLine.groupBy({ by: ["journalId"], where: { journalId: { in: rows.map(row => row.id) } }, _sum: { debit: true, credit: true } }) : [];
    return { rows: rows.map(row => { const sum = totals.find(sum => sum.journalId === row.id); const debit = sum?._sum.debit ?? new Prisma.Decimal(0), credit = sum?._sum.credit ?? new Prisma.Decimal(0); return { ...row, date: row.date.toISOString(), debit: debit.toFixed(2), credit: credit.toFixed(2), difference: debit.minus(credit).toFixed(2) }; }), total, page, pageSize, basis: "Audited manual voucher submissions by UTC accounting date. Type is recorded by the posting workflow; older untyped submissions appear only under All or Legacy. This does not reclassify existing journals or booking receipts." };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 });
}
