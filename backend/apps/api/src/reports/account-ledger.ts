import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ledgerDetails } from "./ledger-details";
import type { PrismaService } from "../common/prisma.service";

/** Posted/reversed ledger, with exact opening carried into the requested UTC window. */
export async function accountLedger(db: PrismaService, q: Record<string, string>, kind = "account-ledger") {
  if (q.view && !["basic","detailed","summary"].includes(q.view)) throw new BadRequestException("Select a supported ledger view");
  const detailed = q.view === "detailed";
  const partyType = kind === "customer-ledger" ? "customer" : kind === "supplier-ledger" ? "supplier" : null;
  const selected = partyType ? q.partyId : q.accountId;
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(selected ?? "")) throw new BadRequestException("Select a ledger account");
  let label: string;
  if (partyType === "customer") {
    const party = await db.customer.findUnique({ where: { id: selected }, select: { fullName: true } });
    if (!party) throw new NotFoundException("Ledger customer unavailable");
    label = party.fullName;
  } else if (partyType === "supplier") {
    const party = await db.supplier.findUnique({ where: { id: selected }, select: { name: true } });
    if (!party) throw new NotFoundException("Ledger supplier unavailable");
    label = party.name;
  } else {
    const account = await db.chartOfAccount.findUnique({ where: { id: selected }, select: { code: true, name: true } });
    if (!account) throw new NotFoundException("Ledger account unavailable");
    label = `${account.code} ${account.name}`;
  }
  const scope: Prisma.JournalLineWhereInput = partyType ? { partyType, partyId: selected } : { accountId: selected };
  const from = q.from ? new Date(q.from + "T00:00:00.000Z") : undefined;
  const until = q.to ? new Date(q.to + "T00:00:00.000Z") : undefined;
  if (until) until.setUTCDate(until.getUTCDate() + 1);
  return db.$transaction(async tx => {
    const posted = { status: { in: ["POSTED", "REVERSED"] as ("POSTED" | "REVERSED")[] } };
    const opening = from ? await tx.journalLine.aggregate({ where: { ...scope, journal: { ...posted, date: { lt: from } } }, _sum: { debit: true, credit: true } }) : null;
    let balance = new Prisma.Decimal(opening?._sum.debit ?? 0).minus(opening?._sum.credit ?? 0);
    const lines = await tx.journalLine.findMany({ where: { ...scope, journal: { ...posted, date: { gte: from, lt: until } } },
      select: { id: true, debit: true, credit: true, memo: true, journal: { select: { id: true, entryNumber: true, date: true, memo: true, kind: true, module: true, sourceId: true } } },
      orderBy: [{ journal: { date: "asc" } }, { journalId: "asc" }, { id: "asc" }], take: 49999 });
    if (lines.length > 49998) throw new BadRequestException("Ledger exceeds 49998 entries; narrow the dates");
    if(q.view === "summary") {
      const sections=new Map<string,{module:string;kind:string;debit:Prisma.Decimal;credit:Prisma.Decimal;vouchers:Set<string>;lines:number}>();
      for(const line of lines) {
        const module=line.journal.module || "(unassigned)",kind=line.journal.kind;
        const key=JSON.stringify([module,kind]);
        let section=sections.get(key);
        if(!section){section={module,kind,debit:new Prisma.Decimal(0),credit:new Prisma.Decimal(0),vouchers:new Set(),lines:0};sections.set(key,section);}
        section.debit=section.debit.plus(line.debit);section.credit=section.credit.plus(line.credit);section.vouchers.add(line.journal.id);section.lines++;
      }
      const rows:Record<string,unknown>[]=[{account:label,section:"Opening",type:"",debit:"0.00",credit:"0.00",net:"0.00",vouchers:0,lines:0,balance:balance.toFixed(2)}];
      const ordered=[...sections.values()].sort((a,b)=>a.module<b.module?-1:a.module>b.module?1:a.kind<b.kind?-1:a.kind>b.kind?1:0);
      for(const section of ordered){const net=section.debit.minus(section.credit);balance=balance.plus(net);rows.push({account:label,section:section.module,type:section.kind,debit:section.debit.toFixed(2),credit:section.credit.toFixed(2),net:net.toFixed(2),vouchers:section.vouchers.size,lines:section.lines,balance:balance.toFixed(2)});}
      rows.push({account:label,section:"Closing",type:"",debit:"0.00",credit:"0.00",net:"0.00",vouchers:0,lines:0,balance:balance.toFixed(2)});
      return rows;
    }
    const detail = detailed ? await ledgerDetails(tx, lines.map(line => line.journal)) : null;
    const rows: Record<string, unknown>[] = [{ account: label, dateUTC: from?.toISOString() ?? "", entry: "Opening", description: "Debit minus credit balance", debit: "0.00", credit: "0.00", balance: balance.toFixed(2) }];
    for (const line of lines) {
      balance = balance.plus(line.debit).minus(line.credit);
      rows.push({ account: label, dateUTC: line.journal.date.toISOString(), entry: line.journal.entryNumber, description: line.memo || line.journal.memo || "", debit: line.debit.toFixed(2), credit: line.credit.toFixed(2), balance: balance.toFixed(2), ...(detail ? detail(line.journal) : {}) });
    }
    rows.push({ account: label, dateUTC: q.to ?? "", entry: "Closing", description: "Debit minus credit balance", debit: "0.00", credit: "0.00", balance: balance.toFixed(2) });
    return rows;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
