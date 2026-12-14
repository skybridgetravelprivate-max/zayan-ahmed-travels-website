import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";
import { postTicketVoucher } from "./ticket-vouchers";
import { AccountingService } from "../finance/accounting.service";
import { AuditService } from "../common/audit.service";
import { SequenceService } from "../common/sequence.service";
import type { AuthUser } from "../auth/auth.types";

test("PG17 ticket quotation snapshot, PKR posting, retry and full audit rollback", { skip: !process.env.ZAT_SYNTHETIC_DATABASE_URL }, async () => {
  const url = new URL(process.env.ZAT_SYNTHETIC_DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/zat_synthetic_[a-z0-9_]+$/);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    for (const [code, type] of [["1300", "ASSET"], ["2100", "LIABILITY"], ["4200", "REVENUE"], ["5100", "EXPENSE"]] as const) await db.chartOfAccount.upsert({ where: { code }, update: {}, create: { code, name: "Synthetic ticket quotation account", type } });
    const tag = randomUUID(), branch = await db.branch.create({ data: { code: tag, name: "Synthetic quotation branch" } });
    const staff = await db.user.create({ data: { username: tag, email: tag + "@example.invalid", fullName: "Synthetic quotation operator", passwordHash: "invalid" } });
    const customer = await db.customer.create({ data: { customerNumber: tag, fullName: "Synthetic quotation customer", branchId: branch.id } });
    const supplier = await db.supplier.create({ data: { name: "Synthetic quotation supplier" } });
    const user = { id: staff.id, isSuperAdmin: false, permissions: ["ticket.view", "ticket.create"], branchIds: [branch.id], defaultBranchId: branch.id } as AuthUser;
    const audit = new AuditService(db as never), seq = new SequenceService(db as never), accounting = new AccountingService(db as never, seq, audit);
    const quotation = { buying: { currency: "SAR", amount: "100.25", roe: "75.1234" }, selling: { currency: "USD", amount: "200.10", roe: "76.1" } };
    const ticket = { ticketNumber: tag, customerId: customer.id, supplierId: supplier.id, net: "15227.61", cost: "7531.12", foreignPricing: quotation };
    const body = { date: "2056-01-02", branchId: branch.id, tickets: [ticket] }, key = randomUUID();
    const saved = await Promise.all(Array.from({ length: 4 }, () => postTicketVoucher(db as never, seq, accounting, audit, user, body, key)));
    assert.equal(new Set(saved.map(row => row.id)).size, 1);
    const issued = saved[0].tickets[0];
    assert.equal(issued.currency, "PKR"); assert.equal(issued.exchangeRate.toString(), "1");
    assert.equal(issued.cost.toFixed(2), "7531.12"); assert.equal(issued.net.toFixed(2), "15227.61"); assert.equal(issued.profit.toFixed(2), "7696.49");
    assert.equal((issued.foreignPricing as { buying: { roe: string } }).buying.roe, "75.1234");
    const entries = await db.journalEntry.findMany({ where: { module: "ticket", sourceId: issued.id }, include: { lines: true } });
    assert.equal(entries.length, 2);
    assert.equal((entries.flatMap(row => row.lines).find(line => line.partyId === customer.id)?.foreignPricing as { amount: string }).amount, "200.10");
    assert.equal((entries.flatMap(row => row.lines).find(line => line.partyId === supplier.id)?.foreignPricing as { amount: string }).amount, "100.25");
    for (const entry of entries) assert.equal(entry.lines.reduce((sum, line) => sum.plus(line.debit).minus(line.credit), new Prisma.Decimal(0)).toFixed(2), "0.00");
    assert.equal(entries.flatMap(row => row.lines).find(line => line.partyId === customer.id)?.debit.toFixed(2), "15227.61");
    assert.equal(entries.flatMap(row => row.lines).find(line => line.partyId === supplier.id)?.credit.toFixed(2), "7531.12");
    // A changed ROE can round to the same cents, but still changes reviewed quotation evidence.
    await assert.rejects(postTicketVoucher(db as never, seq, accounting, audit, user, { ...body, tickets: [{ ...ticket, foreignPricing: { ...quotation, buying: { ...quotation.buying, roe: "75.12339999" } } }] }, key), { status: 409 });
    const counts = { tickets: await db.ticketSale.count(), vouchers: await db.entryVoucher.count(), journals: await db.journalEntry.count() };
    await assert.rejects(postTicketVoucher(db as never, seq, accounting, audit, user, { ...body, tickets: [{ ...ticket, ticketNumber: randomUUID(), net: "15227.62" }] }, randomUUID()), { status: 400 });
    await assert.rejects(db.ticketSale.update({ where: { id: issued.id }, data: { foreignPricing: {} } }));
    const broken = { log: async (entry: Parameters<AuditService["log"]>[0]) => { if (entry.action === "SUBMIT_TICKET_VOUCHER") throw new Error("Synthetic quotation audit failure"); return audit.log(entry); } } as AuditService;
    await assert.rejects(postTicketVoucher(db as never, seq, accounting, broken, user, { ...body, tickets: [{ ...ticket, ticketNumber: randomUUID() }] }, randomUUID()), /Synthetic quotation audit failure/);
    assert.deepEqual({ tickets: await db.ticketSale.count(), vouchers: await db.entryVoucher.count(), journals: await db.journalEntry.count() }, counts);
  } finally { await db.$disconnect(); }
});
