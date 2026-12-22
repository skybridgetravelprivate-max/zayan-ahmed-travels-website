import { ConflictException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

/** Call after locking the parent booking. Financial reversal is not visa withdrawal. */
export async function assertPackageReversalHasNoVisaHistory(tx: Prisma.TransactionClient, bookingId: string) {
  // Include cancelled records: a status alone does not prove the supplier's
  // withdrawal, refund or the package's operational reversal is complete.
  const visa = await tx.umrahVisa.findFirst({ where: { bookingId }, select: { id: true } });
  if (visa) throw new ConflictException("Linked package visa history requires a reviewed operational reversal before financial cancellation");
}
