import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { assertPeopleLinksInBranch } from "../auth/record-scope";

export type VisaInvoiceLink = { passengerId?: string; visaApplicationId?: string };

/** Keeps selected records stable while the invoice, posting and audit commit. */
export async function validateVisaInvoiceLinks(tx: Prisma.TransactionClient, branchId: string, customerId: string, links: VisaInvoiceLink[] | undefined, details: Record<string, string>[] | undefined) {
  if (!links || !details) return;
  const ids = [...new Set(links.map(row => row.passengerId).filter((id): id is string => !!id))].sort();
  if (!ids.length) return;
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "Passenger" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`);
  const passengers = await tx.passenger.findMany({ where: { id: { in: ids }, deletedAt: null } });
  if (passengers.length !== ids.length) throw new NotFoundException("Visa invoice passenger unavailable");
  const customers = [...new Set([customerId, ...passengers.map(row => row.customerId).filter((id): id is string => !!id)])].sort();
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "Customer" WHERE id IN (${Prisma.join(customers)}) ORDER BY id FOR SHARE`);
  const rows = await tx.customer.findMany({ where: { id: { in: customers }, deletedAt: null }, select: { leadId: true } });
  if (rows.length !== customers.length) throw new NotFoundException("Visa invoice customer unavailable");
  const leads = [...new Set(rows.map(row => row.leadId).filter((id): id is string => !!id))].sort();
  if (leads.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM "Lead" WHERE id IN (${Prisma.join(leads)}) ORDER BY id FOR SHARE`);
  const applicationIds = [...new Set(links.map(row => row.visaApplicationId).filter((id): id is string => !!id))].sort();
  if (applicationIds.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM "VisaApplication" WHERE id IN (${Prisma.join(applicationIds)}) ORDER BY id FOR SHARE`);
  const applications = applicationIds.length ? await tx.visaApplication.findMany({ where: { id: { in: applicationIds } } }) : [];
  if (applications.length !== applicationIds.length) throw new NotFoundException("Visa application unavailable");
  const normalize = (text: string) => text.normalize("NFKC").trim().toUpperCase();
  const snapshots: { applicationNo?: string }[] = links.map(() => ({}));
  for (const [index, link] of links.entries()) {
    if (!link.passengerId) continue;
    const passenger = passengers.find(row => row.id === link.passengerId)!;
    await assertPeopleLinksInBranch(tx, { passengerId: passenger.id }, branchId);
    if (normalize(details[index].fullName) !== normalize(passenger.fullName) || !passenger.passportNumber || normalize(details[index].passportNo) !== normalize(passenger.passportNumber)) throw new BadRequestException("Passenger name and passport must match the selected passenger record");
    if (!link.visaApplicationId) continue;
    const application = applications.find(row => row.id === link.visaApplicationId)!;
    if (application.branchId !== branchId) throw new NotFoundException("Visa application unavailable in this invoice branch");
    if (application.passengerId !== passenger.id || (application.customerId && application.customerId !== customerId) || normalize(application.country) !== normalize(details[index].country)) throw new BadRequestException("Visa application must match the selected passenger, billing customer and country");
    if (details[index].visaNumber && (application.status !== "APPROVED" || !application.visaNumber || normalize(application.visaNumber) !== normalize(details[index].visaNumber))) throw new BadRequestException("Recorded visa number must match the approved application");
    snapshots[index] = { applicationNo: application.applicationNo };
  }
  return snapshots;
}
