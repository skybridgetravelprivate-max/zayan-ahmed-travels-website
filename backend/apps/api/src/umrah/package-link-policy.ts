import { ConflictException } from "@nestjs/common";
import { money } from "../finance/money";

export const PACKAGE_LINK_TYPES = {
  TICKET: { table: "TicketSale", field: "ticketSaleId", permission: "ticket.view", modules: ["ticket", "tickets"], amounts: ["fare", "tax", "commission", "discount", "net", "cost", "profit", "paidAmount"] },
  HOTEL: { table: "HotelBooking", field: "hotelBookingId", permission: "hotel.view", modules: ["hotel", "reservation"], amounts: ["cost", "sellingPrice", "discount", "tax", "commission", "net", "paid", "balance"] },
  TRANSPORT: { table: "TransportBooking", field: "transportBookingId", permission: "transport.view", modules: ["transport"], amounts: ["cost", "sellingPrice", "net", "paid"] },
} as const;
export type PackageLinkKind = keyof typeof PACKAGE_LINK_TYPES;

/** A child is an operational record. The package is its sole financial owner. */
export function assertPackageLinkSource(kind: PackageLinkKind, source: Record<string, unknown>, parent: { id: string; branchId: string | null; customerId: string }, component: { cost: string; supplierId?: string }, initial = true) {
  const fail = () => { throw new ConflictException("Select an unpriced operational booking for the same package customer, branch and supplier"); };
  if (source.branchId !== parent.branchId || source.customerId !== parent.customerId || source.deletedAt) fail();
  if (money(component.cost).greaterThan(0) && source.supplierId !== component.supplierId) fail();
  for (const field of PACKAGE_LINK_TYPES[kind].amounts) {
    if (source[field] == null || !money(String(source[field])).isZero()) fail();
  }
  if (source.currency !== undefined && source.currency !== "PKR") fail();
  if (source.exchangeRate !== undefined && !money(String(source.exchangeRate)).equals(1)) fail();
  if (source.foreignPricing != null) fail();
  if (source.invoiceForeignPricing != null) fail();
  if (source.paymentStatus !== undefined && source.paymentStatus !== "UNPAID") fail();
  if (kind === "TRANSPORT" && source.umrahBookingId != null && source.umrahBookingId !== parent.id) fail();
  if (initial && /CANCEL|REFUND|REISSU|VOID|COMPLET|CHECKED_OUT/i.test(String(source.status))) fail();
}
