import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import { quotationCurrencies, readForeignLinePricing } from "../../../../packages/config/foreign-pricing.cjs";

const Decimal = Prisma.Decimal.clone({ precision: 50 });
export const foreignReportBasis = "Recorded nominal journal amounts in one selected currency, posted/reversed journals through the selected UTC cutoff. Opening includes earlier dated entries; profit/loss uses period activity only. Unquoted historical PKR entries, PKR-only receipts/refunds and exchange revaluation are excluded; no foreign amount or historical ROE is inferred. This is a nominal subledger, not invoice-settlement reconciliation. Different currencies are never added together. Account classifications and party names are current; ledger quotations are immutable snapshots.";

export async function foreignLedger(db: PrismaService, kind: string, q: Record<string, string>) {
  if (!quotationCurrencies.includes(q.currency) || q.currency === "PKR") throw new BadRequestException("Select a foreign ledger currency");
  const day = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "") || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value) throw new BadRequestException("Select valid foreign report dates");
    return new Date(value + "T00:00:00.000Z");
  };
  const from = day(q.from), until = day(q.to); until.setUTCDate(until.getUTCDate() + 1);
  if (from.getUTCFullYear() < 1 || until.getUTCFullYear() > 9999 || until <= from || until.getTime() - from.getTime() > 366 * 86400000) throw new BadRequestException("Select a foreign period of 1–366 UTC days");
  const customer = kind === "foreign-customer-ledger", supplier = kind === "foreign-supplier-ledger", ledger = kind.endsWith("-ledger");
  const selected = customer || supplier ? q.partyId : ledger ? q.accountId : undefined;
  if (ledger && !/^[A-Za-z0-9_-]{1,80}$/.test(selected || "")) throw new BadRequestException("Select a foreign ledger account");
  return db.$transaction(async tx => {
    let label = "";
    if (customer) { const row = await tx.customer.findUnique({ where: { id: selected }, select: { fullName: true } }); if (!row) throw new NotFoundException("Foreign ledger customer unavailable"); label = row.fullName; }
    else if (supplier) { const row = await tx.supplier.findUnique({ where: { id: selected }, select: { name: true } }); if (!row) throw new NotFoundException("Foreign ledger supplier unavailable"); label = row.name; }
    else if (ledger) { const row = await tx.chartOfAccount.findUnique({ where: { id: selected }, select: { code: true, name: true } }); if (!row) throw new NotFoundException("Foreign ledger account unavailable"); label = `${row.code} ${row.name}`; }
    const lines = await tx.journalLine.findMany({ where: {
      foreignPricing: { path: ["currency"], equals: q.currency },
      ...(customer || supplier ? { partyType: customer ? "customer" : "supplier", partyId: selected, account: { code: customer ? "1300" : "2100" } } : ledger ? { accountId: selected } : {}),
      journal: { status: { in: ["POSTED", "REVERSED"] }, date: { lt: until } },
    }, include: { journal: { select: { entryNumber: true, date: true, memo: true } }, account: { select: { code: true, name: true, type: true } } }, orderBy: [{ journal: { date: "asc" } }, { journalId: "asc" }, { id: "asc" }], take: 50001 });
    if (lines.length > 50000) throw new BadRequestException("Foreign report exceeds 50000 quoted lines through cutoff; select an earlier cutoff or a specific ledger");
    const groups = new Map<string, { account: string; type: string; opening: InstanceType<typeof Decimal>; debit: InstanceType<typeof Decimal>; credit: InstanceType<typeof Decimal> }>();
    const rows: Record<string, unknown>[] = []; let balance = new Decimal(0), opened = false;
    for (const line of lines) {
      let quotation;
      try { quotation = readForeignLinePricing(line.foreignPricing); }
      catch { throw new BadRequestException("Saved foreign journal evidence needs review"); }
      if (!quotation || quotation.currency !== q.currency || !new Decimal(quotation.baseAmount).equals(new Decimal(line.debit.toString()).plus(line.credit.toString()))) throw new BadRequestException("Foreign journal amounts do not reconcile");
      const debit = new Decimal(line.debit.greaterThan(0) ? quotation.amount : 0), credit = new Decimal(line.credit.greaterThan(0) ? quotation.amount : 0), earlier = line.journal.date < from;
      if (ledger) {
        if (!earlier && !opened) { rows.push({ account: label, currency: q.currency, dateUTC: q.from, entry: "Opening", description: "Recorded nominal debit minus credit", debit: "0.00", credit: "0.00", balance: balance.toFixed(2) }); opened = true; }
        balance = balance.plus(debit).minus(credit);
        if (!earlier) rows.push({ account: label, currency: q.currency, dateUTC: line.journal.date.toISOString(), entry: line.journal.entryNumber, description: line.memo || line.journal.memo, roe: quotation.roe, conversion: quotation.action, debit: debit.toFixed(2), credit: credit.toFixed(2), balance: balance.toFixed(2) });
      } else {
        const group = groups.get(line.accountId) || { account: `${line.account.code} ${line.account.name}`, type: line.account.type, opening: new Decimal(0), debit: new Decimal(0), credit: new Decimal(0) };
        if (earlier) group.opening = group.opening.plus(debit).minus(credit);
        else { group.debit = group.debit.plus(debit); group.credit = group.credit.plus(credit); }
        groups.set(line.accountId, group);
      }
    }
    if (ledger) {
      if (!opened) rows.push({ account: label, currency: q.currency, dateUTC: q.from, entry: "Opening", description: "Recorded nominal debit minus credit", debit: "0.00", credit: "0.00", balance: balance.toFixed(2) });
      rows.push({ account: label, currency: q.currency, dateUTC: q.to, entry: "Closing", description: "Recorded nominal debit minus credit", debit: "0.00", credit: "0.00", balance: balance.toFixed(2) });
      return rows;
    }
    return [...groups.values()].sort((a,b) => a.account.localeCompare(b.account)).filter(row => kind !== "foreign-profit-loss" || ["REVENUE", "EXPENSE"].includes(row.type)).map(row => kind === "foreign-profit-loss" ? { account: row.account, type: row.type, currency: q.currency, income: row.type === "REVENUE" ? row.credit.minus(row.debit).toFixed(2) : "0.00", expense: row.type === "EXPENSE" ? row.debit.minus(row.credit).toFixed(2) : "0.00", contribution: row.credit.minus(row.debit).toFixed(2) } : { account: row.account, type: row.type, currency: q.currency, opening: row.opening.toFixed(2), debit: row.debit.toFixed(2), credit: row.credit.toFixed(2), closing: row.opening.plus(row.debit).minus(row.credit).toFixed(2) });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
