import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";

export function accountSubtree(accounts: { id: string; parentId: string | null }[], root: string) {
  if (!accounts.some(row => row.id === root)) throw new NotFoundException("Account head unavailable");
  const children = new Map<string, string[]>();
  for (const row of accounts) if (row.parentId) {
    const list = children.get(row.parentId) ?? []; list.push(row.id); children.set(row.parentId, list);
  }
  const visited = new Set<string>(), queue = [root];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (visited.has(id)) throw new BadRequestException("Account hierarchy requires review");
    visited.add(id); queue.push(...(children.get(id) ?? []));
  }
  return visited;
}

/** Existing posted-ledger basis, with explicit UTC day boundaries and one snapshot. */
export async function periodTrialBalance(db: PrismaService, key: string, q: Record<string, string>) {
  const head = key === "head-wise-trial-balance";
  if (!q.to || (!head && !q.from)) throw new BadRequestException("Select the required trial balance dates");
  if (head && !/^[A-Za-z0-9_-]{1,80}$/.test(q.headId ?? "")) throw new BadRequestException("Select an account head");
  const from = head ? undefined : new Date(q.from + "T00:00:00.000Z");
  const until = new Date(q.to + "T00:00:00.000Z"); until.setUTCDate(until.getUTCDate() + 1);
  return db.$transaction(async tx => {
    const all = await tx.chartOfAccount.findMany({ where: { deletedAt: null }, select: { id: true, parentId: true, code: true, name: true, isPosting: true }, orderBy: { code: "asc" } });
    const selected = head ? accountSubtree(all, q.headId) : null;
    const accounts = all.filter(row => row.isPosting && (!selected || selected.has(row.id)));
    const accountId = { in: accounts.map(row => row.id) }, status = { in: ["POSTED", "REVERSED"] as ("POSTED" | "REVERSED")[] };
    const opening = from ? await tx.journalLine.groupBy({ by: ["accountId"], where: { accountId, journal: { status, date: { lt: from } } }, _sum: { debit: true, credit: true } }) : [];
    const movement = await tx.journalLine.groupBy({ by: ["accountId"], where: { accountId, journal: { status, date: { gte: from, lt: until } } }, _sum: { debit: true, credit: true } });
    const before = new Map(opening.map(row => [row.accountId, row._sum])), during = new Map(movement.map(row => [row.accountId, row._sum]));
    return accounts.map(account => {
      const prior = before.get(account.id), current = during.get(account.id);
      const openingBalance = new Prisma.Decimal(prior?.debit ?? 0).minus(prior?.credit ?? 0);
      const debit = new Prisma.Decimal(current?.debit ?? 0), credit = new Prisma.Decimal(current?.credit ?? 0);
      return { account: `${account.code} ${account.name}`, openingBalance: openingBalance.toFixed(2), debit: debit.toFixed(2), credit: credit.toFixed(2), closingBalance: openingBalance.plus(debit).minus(credit).toFixed(2) };
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
