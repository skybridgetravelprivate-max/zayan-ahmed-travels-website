import { ConflictException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { storedPackageFinancials } from "./stored-package-voucher";
import { PACKAGE_LINK_TYPES, type PackageLinkKind } from "./package-link-policy";

export type PackageOperationalEvidence = { linkId: string; componentIndex: number; kind: PackageLinkKind; source: Record<string, unknown> };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The parent is already locked by the financial workflow. Never cancel a provider booking here. */
export async function pendingPackageOperationalReversal(tx: Prisma.TransactionClient, bookingId: string): Promise<PackageOperationalEvidence[]> {
  const links = await tx.packageComponentLink.findMany({ where: { bookingId }, orderBy: { componentIndex: "asc" }, take: 101 });
  if (!links.length) return [];
  const parent = await tx.umrahBooking.findUniqueOrThrow({ where: { id: bookingId } }), financials = storedPackageFinancials(parent.packageComponents);
  const fail = () => { throw new ConflictException("Package operational links or provider history require review"); };
  if (!parent.packageSubmissionHash || !financials || links.length > 100) return fail();
  for (const link of links) {
    const kind = link.kind as PackageLinkKind, config = PACKAGE_LINK_TYPES[kind], component = financials.components[link.componentIndex];
    if (!config || !component || component.kind !== kind || link.componentHash !== hash([bookingId, link.componentIndex, component])) return fail();
    const targetId = link[config.field];
    if (!targetId || link.requestHash !== hash([bookingId, link.componentIndex, kind, targetId, link.componentHash])) return fail();
  }
  try {
    const [row] = await tx.$queryRaw<{ operations: PackageOperationalEvidence[] }[]>`SELECT pending_package_operation_evidence(${bookingId},false) AS operations`;
    if (!row || !Array.isArray(row.operations) || row.operations.length !== links.length) return fail();
    return row.operations;
  } catch (error) {
    if (error instanceof Error && /Package operational/.test(error.message)) return fail();
    throw error;
  }
}
