import { ConflictException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { ReceiptSource } from "./receipt-operations";

export async function assertNoForeignSettledRefund(db: Pick<Prisma.TransactionClient, "foreignSettlementAllocation">, source: ReceiptSource, id: string) {
  if (await db.foreignSettlementAllocation.findFirst({ where: { receipt: { [source]: id } }, select: { id: true } })) throw new ConflictException("This invoice has a recorded foreign settlement; refund or reissue requires a reviewed currency credit/payout workflow");
}
