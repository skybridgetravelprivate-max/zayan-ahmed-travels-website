import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { money } from "../finance/money";

/** Existing booking arithmetic, retaining exact cents through persistence/posting. */
export function bookingTotals(input: Record<string, unknown>) {
  const cost = money(input.cost ?? 0);
  const selling = money(input.sellingPrice ?? 0);
  const discount = money(input.discount ?? 0);
  const tax = money(input.tax ?? 0);
  const commission = money(input.commission ?? 0);
  const paid = money(input.paid ?? 0);
  const net = money(selling.minus(discount).plus(tax));
  // Preserve the existing 50-paisa tolerance; changing it requires a business decision.
  if (paid.minus(net).greaterThan("0.50"))
    throw new BadRequestException("Paid amount exceeds selling total.");
  const profit = net.minus(cost).minus(commission);
  if (profit.abs().greaterThan("9999999999999999.99"))
    throw new BadRequestException("Profit is outside the permitted range");
  return { cost, selling, discount, tax, commission, paid, net, profit,
    balance: Prisma.Decimal.max(net.minus(paid), 0) };
}
