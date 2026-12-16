import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { money } from "../finance/money";
import type { ReservationInput } from "./reservation.service";
import { stayDetails } from "./stay-details";
import { invoiceContextInput } from "../finance/invoice-context";
import { hotelNightlyPricing, type HotelNightlyPricing } from "../../../../packages/config/hotel-nightly-pricing.cjs";

function object(raw: unknown, fields: string[]) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequestException("Invalid hotel invoice");
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).some(key => !fields.includes(key))) throw new BadRequestException("Unsupported hotel invoice field");
  return value;
}
function id(value: unknown, required = true): string | undefined {
  if (!required && value === undefined) return undefined;
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new BadRequestException("Select a valid hotel invoice reference");
  return value;
}
function day(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new BadRequestException("Use valid UTC invoice and stay dates");
  return value;
}
function count(value: unknown, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) throw new BadRequestException(`Use a whole quantity from 1 to ${max}`);
  return value;
}

/** Explicit PKR per-room-per-night prices, converted to existing whole-stay room amounts. */
export function hotelInvoiceInput(raw: unknown) {
  const input = object(raw, ["date", "branchId", "customerId", "notes", "stays", "context"]);
  const date = day(input.date), branchId = id(input.branchId, false), customerId = id(input.customerId)!;
  if (input.notes !== undefined && (typeof input.notes !== "string" || input.notes.length > 2000)) throw new BadRequestException("Notes must be at most 2000 characters");
  if (!Array.isArray(input.stays) || !input.stays.length || input.stays.length > 20) throw new BadRequestException("Use 1–20 hotel rows");
  const stays = input.stays.map(raw => {
    const row = object(raw, ["hotelId", "supplierId", "roomTypeId", "checkIn", "nights", "rooms", "occupancy", "buyingPerNight", "sellingPerNight", "confirmationNo", "mealPlan", "roomView", "adultsPerRoom", "childrenPerRoom", "cancellationDeadline", "roomPassengers", "foreignNightlyPricing"]);
    const hotelId = id(row.hotelId)!, supplierId = id(row.supplierId, false), roomTypeId = id(row.roomTypeId, false);
    const checkIn = day(row.checkIn), nights = count(row.nights, 366), rooms = count(row.rooms, 20), occupancy = count(row.occupancy, 20);
    let roomPassengers: string[][] | undefined;
    if (row.roomPassengers !== undefined) {
      if (!Array.isArray(row.roomPassengers) || row.roomPassengers.length !== rooms) throw new BadRequestException("Provide one guest list per hotel room");
      const selected = new Set<string>();
      const assigned = row.roomPassengers.map(raw => {
        if (!Array.isArray(raw) || raw.length > occupancy) throw new BadRequestException("Selected guests exceed room occupancy");
        return raw.map(value => {
          const passengerId = id(value)!;
          if (selected.has(passengerId)) throw new BadRequestException("Assign each guest once per hotel row");
          selected.add(passengerId);
          return passengerId;
        }).sort();
      });
      if (selected.size) roomPassengers = assigned;
    }
    let nightlyPricing: HotelNightlyPricing | undefined;
    if (row.foreignNightlyPricing !== undefined) {
      if (row.buyingPerNight !== undefined || row.sellingPerNight !== undefined) throw new BadRequestException("Use either quoted nightly prices or PKR nightly prices");
      try { nightlyPricing = hotelNightlyPricing(row.foreignNightlyPricing, nights, rooms); }
      catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "Invalid hotel quotation"); }
    }
    const buying = money(nightlyPricing ? nightlyPricing.nightly.buying.amount : row.buyingPerNight), selling = money(nightlyPricing ? nightlyPricing.nightly.selling.amount : row.sellingPerNight);
    if (buying.greaterThan(0) && !supplierId) throw new BadRequestException("Select a supplier for hotel buying costs");
    if (row.confirmationNo !== undefined && (typeof row.confirmationNo !== "string" || row.confirmationNo.length > 100)) throw new BadRequestException("Confirmation must be at most 100 characters");
    const checkout = new Date(checkIn + "T00:00:00.000Z"); checkout.setUTCDate(checkout.getUTCDate() + nights);
    if (checkout.getUTCFullYear() > 9999) throw new BadRequestException("Stay dates exceed the supported calendar");
    const details = stayDetails({ mealPlan: row.mealPlan as string, roomView: row.roomView as string, adultsPerRoom: row.adultsPerRoom as number, childrenPerRoom: row.childrenPerRoom as number, cancellationDeadline: row.cancellationDeadline as string }, [occupancy]);
    return { hotelId, supplierId, roomTypeId, checkIn, checkOut: checkout.toISOString().slice(0, 10), nights, rooms, occupancy, buyingPerNight: buying.toFixed(2), sellingPerNight: selling.toFixed(2), confirmationNo: typeof row.confirmationNo === "string" ? row.confirmationNo.trim() : "", ...details, ...(roomPassengers ? { roomPassengers } : {}), ...(nightlyPricing ? { nightlyPricing } : {}) };
  });
  if (stays.reduce((sum, row) => sum + row.rooms, 0) > 100) throw new BadRequestException("Use at most 100 rooms per invoice");
  const cost = stays.reduce((sum, row) => sum.plus(row.nightlyPricing ? row.nightlyPricing.quotation.buying.baseAmount : money(row.buyingPerNight).times(row.nights).times(row.rooms)), new Prisma.Decimal(0));
  const selling = stays.reduce((sum, row) => sum.plus(row.nightlyPricing ? row.nightlyPricing.quotation.selling.baseAmount : money(row.sellingPerNight).times(row.nights).times(row.rooms)), new Prisma.Decimal(0));
  if (cost.greaterThan("1000000000000") || selling.greaterThan("1000000000000")) throw new BadRequestException("Hotel invoice totals exceed the supported amount");
  const notes = typeof input.notes === "string" ? input.notes.trim() : "";
  const reservation: ReservationInput = { branchId, customerId, notes, segments: stays.map(row => ({ hotelId: row.hotelId, supplierId: row.supplierId, checkIn: row.checkIn + "T00:00:00.000Z", checkOut: row.checkOut + "T00:00:00.000Z", confirmationNo: row.confirmationNo || undefined, mealPlan: row.mealPlan, roomView: row.roomView, adultsPerRoom: row.adultsPerRoom, childrenPerRoom: row.childrenPerRoom, cancellationDeadline: row.cancellationDeadline, rooms: Array.from({ length: row.rooms }, (_, index) => ({ ...(row.roomPassengers?.[index]?.length ? { passengerIds: row.roomPassengers[index] } : {}), roomTypeId: row.roomTypeId, occupancy: row.occupancy, supplierCost: row.nightlyPricing?.roomCosts[index] ?? money(row.buyingPerNight).times(row.nights).toFixed(2), sellingPrice: row.nightlyPricing?.roomSelling[index] ?? money(row.sellingPerNight).times(row.nights).toFixed(2) })) })) };
  return { date, branchId, customerId, notes, stays, reservation, context: invoiceContextInput(input.context) };
}
