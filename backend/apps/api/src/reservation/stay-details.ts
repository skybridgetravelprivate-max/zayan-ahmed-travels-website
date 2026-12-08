import { BadRequestException } from "@nestjs/common";

export type StayDetails = { mealPlan?: string; roomView?: string; adultsPerRoom?: number; childrenPerRoom?: number; cancellationDeadline?: string };

/** Stated stay details only; recording a deadline does not cancel or confirm a supplier booking. */
export function stayDetails(raw: StayDetails, occupancies: number[]): StayDetails {
  const plain = (value: unknown, label: string) => {
    if (value == null || value === "") return undefined;
    if (typeof value !== "string" || value.length > 100 || /[\u0000-\u001f\u007f]/.test(value)) throw new BadRequestException(`${label} must be plain text, at most 100 characters`);
    return value.trim() || undefined;
  };
  const mealPlan = plain(raw.mealPlan, "Meal plan"), roomView = plain(raw.roomView, "Room view");
  const adults = raw.adultsPerRoom ?? undefined, children = raw.childrenPerRoom ?? undefined;
  if (adults !== undefined || children !== undefined) {
    if (!Number.isInteger(adults) || !Number.isInteger(children) || adults! < 0 || children! < 0 || adults! + children! < 1 || adults! + children! > 20 || occupancies.some(cap => !Number.isInteger(cap) || adults! + children! > cap)) throw new BadRequestException("Enter adults and children per room within the selected occupancy");
  }
  const deadline = raw.cancellationDeadline ?? undefined;
  if (deadline !== undefined && (typeof deadline !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(deadline) || !Number.isFinite(Date.parse(deadline)) || new Date(deadline).toISOString() !== deadline || new Date(deadline).getUTCFullYear() < 1)) throw new BadRequestException("Use a valid UTC cancellation deadline to the minute");
  return { mealPlan, roomView, adultsPerRoom: adults, childrenPerRoom: children, cancellationDeadline: deadline };
}
