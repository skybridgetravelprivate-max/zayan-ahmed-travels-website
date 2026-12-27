import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import type { AuthUser } from "../auth/auth.types";

export const directoryHeads = [
  { key: "all", label: "All heads" }, { key: "customers", label: "Customer" },
  { key: "suppliers", label: "Suppliers" }, { key: "agents", label: "Agent" },
  { key: "cash", label: "Cash In Hand" }, { key: "bank", label: "Bank" },
  { key: "ASSET", label: "Other asset accounts" }, { key: "LIABILITY", label: "Liability accounts" },
  { key: "EQUITY", label: "Capital / equity" }, { key: "REVENUE", label: "Income accounts" },
  { key: "EXPENSE", label: "Expense accounts" },
] as const;

type DirectoryRow = { id: string; resource: string; name: string; code: string; head: string; headKey: string; status: string; ledger: string | null; ledgerId: string | null };
/** A directory of actual records, not a balance or a remapping of the chart of accounts. */
export async function accountDirectory(db: PrismaService, user: AuthUser, q: Record<string, string>) {
  if (!user.isSuperAdmin) throw new ForbiddenException("Global accounts require Super Admin access");
  if (!q || typeof q !== "object" || Array.isArray(q) || Object.values(q).some(value => typeof value !== "string")) throw new BadRequestException("Use single text directory filters");
  if (Object.keys(q).some(key => !["head", "q", "page", "pageSize", "sort", "direction"].includes(key))) throw new BadRequestException("Unsupported directory filter");
  const head = q.head || "all", term = (q.q || "").trim(), sort = q.sort || "head", direction = q.direction || "asc";
  if (!directoryHeads.some(row => row.key === head) || term.length > 100 || /[\u0000-\u001f\u007f]/.test(term) || !["head", "name"].includes(sort) || !["asc", "desc"].includes(direction)) throw new BadRequestException("Invalid directory filters");
  if (!/^[1-9]\d{0,5}$/.test(q.page || "1") || !["10", "25", "50", "100"].includes(q.pageSize || "25")) throw new BadRequestException("Invalid directory pagination");
  const page = Number(q.page || 1), pageSize = Number(q.pageSize || 25);
  const directory = Prisma.sql`WITH directory AS (
    SELECT id, 'customers'::text AS resource, "fullName" AS name, "customerNumber" AS code, 'Customer'::text AS head, 'customers'::text AS "headKey", 'RECORDED'::text AS status, 'customer-ledger'::text AS ledger, id AS "ledgerId" FROM "Customer" WHERE "deletedAt" IS NULL
    UNION ALL SELECT id, 'suppliers', name, '', 'Supplier: ' || kind, 'suppliers', status, 'supplier-ledger', id FROM "Supplier" WHERE "deletedAt" IS NULL
    UNION ALL SELECT id, 'agents', name, '', 'Agent', 'agents', status, NULL, NULL FROM "Agent"
    UNION ALL SELECT a.id, 'cash-accounts', a.name, '', 'Cash In Hand', 'cash', a.status, CASE WHEN c.id IS NOT NULL THEN 'account-ledger' END, c.id FROM "CashAccount" a LEFT JOIN "ChartOfAccount" c ON c.id=a."coaId" AND c."deletedAt" IS NULL WHERE a."deletedAt" IS NULL
    UNION ALL SELECT a.id, 'bank-accounts', a.name, '', 'Bank', 'bank', a.status, CASE WHEN c.id IS NOT NULL THEN 'account-ledger' END, c.id FROM "BankAccount" a LEFT JOIN "ChartOfAccount" c ON c.id=a."coaId" AND c."deletedAt" IS NULL WHERE a."deletedAt" IS NULL
    UNION ALL SELECT a.id, 'chart-of-accounts', a.name, a.code,
      CASE WHEN a.code='1100' THEN 'Cash In Hand' WHEN a.code='1200' THEN 'Bank' ELSE COALESCE(p.name,a.type::text) END,
      CASE WHEN a.code='1100' THEN 'cash' WHEN a.code='1200' THEN 'bank' ELSE a.type::text END,
      a.status, 'account-ledger', a.id FROM "ChartOfAccount" a LEFT JOIN "ChartOfAccount" p ON p.id=a."parentId" AND p."deletedAt" IS NULL WHERE a."deletedAt" IS NULL
  )`;
  const where = Prisma.sql`WHERE (${head}='all' OR "headKey"=${head}) AND (${term}='' OR strpos(lower(name),lower(${term}))>0 OR strpos(lower(code),lower(${term}))>0 OR strpos(lower(head),lower(${term}))>0)`;
  const order = sort === "name" ? (direction === "asc" ? Prisma.sql`lower(name) ASC, head ASC` : Prisma.sql`lower(name) DESC, head ASC`) : (direction === "asc" ? Prisma.sql`head ASC, lower(name) ASC` : Prisma.sql`head DESC, lower(name) ASC`);
  return db.$transaction(async tx => {
    const [count] = await tx.$queryRaw<{ total: bigint }[]>(Prisma.sql`${directory} SELECT COUNT(*) AS total FROM directory ${where}`);
    const total = Number(count.total);
    if (!Number.isSafeInteger(total)) throw new BadRequestException("Directory is too large");
    const rows = await tx.$queryRaw<DirectoryRow[]>(Prisma.sql`${directory} SELECT * FROM directory ${where} ORDER BY ${order}, resource ASC, id ASC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);
    return { heads: directoryHeads, rows, total, page, pageSize, basis: "Actual customer, supplier, agent, cash/bank and chart records. Head labels use recorded supplier kinds and chart parents. Only explicitly linked cash/bank ledgers are offered; no balances are inferred from account-master openings." };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 });
}
