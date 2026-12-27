import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../common/prisma.service";
import { foreignLinePricing, quotationCurrencies, readForeignLinePricing } from "../../../../packages/config/foreign-pricing.cjs";
import { accountSubtree } from "./period-trial-balance";

const Decimal = Prisma.Decimal.clone({ precision: 50, rounding: Prisma.Decimal.ROUND_HALF_UP });
export const foreignControlKeys = ["foreign-cash-flow", "foreign-bank-flow", "foreign-valuation"];
export const foreignControlBasis = "Recorded quoted nominal amounts only, one currency, posted/reversed journals through the selected UTC end day. Cash/bank includes the control account and its current descendants. Unquoted PKR lines are counted but no foreign units are inferred; account-master opening amounts and other currencies are excluded. These are ledger quotations, not verified physical cash or bank statement balances. Valuation uses your stated closing rate against the quoted PKR carrying amount; it is a review worksheet, not a posted revaluation, settlement or tax calculation. No journal is created. Account classifications/hierarchy are current.";

function day(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "") || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value || Number(value.slice(0, 4)) < 1) throw new BadRequestException("Select valid foreign control dates");
  return new Date(value + "T00:00:00.000Z");
}

/** Snapshot-based reporting. Does not create, amend or reverse accounting entries. */
export async function foreignControls(db: PrismaService, key: string, q: Record<string, string>) {
  if (!foreignControlKeys.includes(key) || !quotationCurrencies.includes(q.currency) || q.currency === "PKR") throw new BadRequestException("Select a supported foreign control report and currency");
  const valuation = key === "foreign-valuation", from = day(valuation ? q.to : q.from), end = day(q.to), until = new Date(end);
  until.setUTCDate(until.getUTCDate() + 1);
  const days = (until.getTime() - from.getTime()) / 86400000;
  if (until.getUTCFullYear() > 9999 || days < 1 || days > 366) throw new BadRequestException("Select a foreign flow window of 1–366 UTC days");
  let rate: ReturnType<typeof foreignLinePricing> | undefined;
  if (valuation) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(q.accountId || "")) throw new BadRequestException("Select the monetary ledger account to review");
    try { rate = foreignLinePricing({ currency: q.currency, amount: "0", roe: q.closingRoe, action: q.conversion }); }
    catch { throw new BadRequestException("Select multiply/divide and a positive closing ROE with up to eight decimal places"); }
  }
  return db.$transaction(async tx => {
    const accounts = await tx.chartOfAccount.findMany({ select: { id: true, parentId: true, code: true, name: true, type: true }, take: 50001 });
    if (accounts.length > 50000) throw new BadRequestException("Account hierarchy exceeds the report limit");
    const root = valuation ? accounts.find(a => a.id === q.accountId) : accounts.find(a => a.code === (key === "foreign-cash-flow" ? "1100" : "1200"));
    if (!root) throw new NotFoundException("Foreign control account unavailable");
    if (valuation ? !["ASSET", "LIABILITY"].includes(root.type) : root.type !== "ASSET") throw new BadRequestException("Choose an asset or liability monetary account; cash/bank controls must be assets");
    const ids = valuation ? [root.id] : [...accountSubtree(accounts, root.id)];
    const lines = await tx.journalLine.findMany({ where: { accountId: { in: ids }, journal: { status: { in: ["POSTED", "REVERSED"] }, date: { lt: until } } }, select: { debit: true, credit: true, foreignPricing: true, journal: { select: { date: true } } }, take: 50001 });
    if (lines.length > 50000) throw new BadRequestException("Foreign control report exceeds 50000 historical lines; choose an earlier cutoff or an individual valuation account");
    let opening = new Decimal(0), nominal = new Decimal(0), carrying = new Decimal(0), unquotedBase = new Decimal(0), unquotedCount = 0;
    const movements = new Map<string, { debit: InstanceType<typeof Decimal>; credit: InstanceType<typeof Decimal>; unquoted: number }>();
    for (const line of lines) {
      const dateUTC = line.journal.date.toISOString().slice(0, 10), earlier = line.journal.date < from;
      const movement = movements.get(dateUTC) ?? { debit: new Decimal(0), credit: new Decimal(0), unquoted: 0 };
      if (line.foreignPricing === null) {
        unquotedBase = unquotedBase.plus(line.debit.toString()).minus(line.credit.toString());
        if (valuation || earlier) unquotedCount++;
        else { movement.unquoted++; movements.set(dateUTC, movement); }
        continue;
      }
      let quote;
      try { quote = readForeignLinePricing(line.foreignPricing); }
      catch { throw new BadRequestException("Saved foreign control quotation needs review"); }
      if (!quote || line.debit.greaterThan(0) === line.credit.greaterThan(0) || !new Decimal(quote.baseAmount).equals(new Decimal(line.debit.toString()).plus(line.credit.toString()))) throw new BadRequestException("Foreign control quotation does not reconcile with its PKR line");
      if (quote.currency !== q.currency) continue;
      const debit = new Decimal(line.debit.greaterThan(0) ? quote.amount : 0), credit = new Decimal(line.credit.greaterThan(0) ? quote.amount : 0);
      nominal = nominal.plus(debit).minus(credit);
      carrying = carrying.plus(line.debit.toString()).minus(line.credit.toString());
      if (earlier) opening = opening.plus(debit).minus(credit);
      else { movement.debit = movement.debit.plus(debit); movement.credit = movement.credit.plus(credit); movements.set(dateUTC, movement); }
    }
    const account = `${root.code} ${root.name}`;
    if (valuation && rate) {
      const converted = (rate.action === "MULTIPLY" ? nominal.times(rate.roe) : nominal.div(rate.roe)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      return [{ account, accountType: root.type, currency: q.currency, cutoffUTC: q.to, nominalDebitMinusCredit: nominal.toFixed(2), quotedCarryingPKR: carrying.toFixed(2), closingRoe: rate.roe, conversion: rate.action, valuedPKR: converted.toFixed(2), differenceDebitMinusCreditPKR: converted.minus(carrying).toFixed(2), excludedUnquotedLines: unquotedCount, excludedUnquotedPKR: unquotedBase.toFixed(2), status: unquotedCount ? "PARTIAL_QUOTED_BASIS_REVIEW" : "QUOTED_BASIS_REVIEW", posted: false }];
    }
    let balance = opening;
    return Array.from({ length: days }, (_, index) => {
      const dateUTC = new Date(from.getTime() + index * 86400000).toISOString().slice(0, 10), movement = movements.get(dateUTC);
      const debit = movement?.debit ?? new Decimal(0), credit = movement?.credit ?? new Decimal(0), before = balance;
      balance = balance.plus(debit).minus(credit); unquotedCount += movement?.unquoted ?? 0;
      return { account, currency: q.currency, dateUTC, openingNominal: before.toFixed(2), debitNominal: debit.toFixed(2), creditNominal: credit.toFixed(2), closingNominal: balance.toFixed(2), excludedUnquotedLinesThroughDay: unquotedCount, status: unquotedCount ? "PARTIAL_QUOTED_BASIS_REVIEW" : "QUOTED_BASIS" };
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
