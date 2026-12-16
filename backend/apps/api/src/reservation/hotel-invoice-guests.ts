import { NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";

/** Guests may have different customer accounts, but never a different invoice branch. */
export async function lockHotelInvoiceGuests(tx: Prisma.TransactionClient, branchId: string, customerId: string, passengerIds: string[]) {
  const ids = [...new Set(passengerIds)].sort();
  if (!ids.length) return;
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "Passenger" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`);
  const passengers = await tx.passenger.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { customerId: true } });
  if (passengers.length !== ids.length || passengers.some(row => !row.customerId)) throw new NotFoundException("Hotel guest unavailable");
  const customerIds = [...new Set([customerId, ...passengers.map(row => row.customerId!)])].sort();
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "Customer" WHERE id IN (${Prisma.join(customerIds)}) ORDER BY id FOR SHARE`);
  const customers = await tx.customer.findMany({ where: { id: { in: customerIds }, branchId, deletedAt: null }, select: { leadId: true } });
  if (customers.length !== customerIds.length) throw new NotFoundException("Guests must belong to the hotel invoice branch");
  const leadIds = [...new Set(customers.map(row => row.leadId).filter((id): id is string => !!id))].sort();
  if (leadIds.length) {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Lead" WHERE id IN (${Prisma.join(leadIds)}) ORDER BY id FOR SHARE`);
    if (await tx.lead.count({ where: { id: { in: leadIds }, branchId } }) !== leadIds.length) throw new NotFoundException("Guest ownership needs branch review");
  }
}
