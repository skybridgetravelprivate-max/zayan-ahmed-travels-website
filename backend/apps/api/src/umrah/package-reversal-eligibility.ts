import { ConflictException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

export type PackageVisaReversalEvidence = { id: string; status: string; passengerId: string; supplierId: string | null; cost: string; sellingPrice: string };

/** Locks the parent and children; the database repeats eligibility at closure. */
export async function pendingPackageVisaReversal(tx: Prisma.TransactionClient, bookingId: string): Promise<PackageVisaReversalEvidence[]> {
  try {
    const [row] = await tx.$queryRaw<{ visas: PackageVisaReversalEvidence[] }[]>`SELECT pending_package_visa_evidence(${bookingId},false) AS visas`;
    if (!row || !Array.isArray(row.visas)) throw new Error("Package visa evidence unavailable");
    return row.visas;
  } catch (error) {
    if (error instanceof Error && /Package visa/.test(error.message)) throw new ConflictException("Package visa processing or component history changed; review the operational reversal");
    throw error;
  }
}
