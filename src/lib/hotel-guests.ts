export const hotelGuestPrefix = (stay: number, room: number) => `hotel_guest_${stay}_${room}_`;

export function hotelRoomGuestPayload(form: FormData, stay: number, rooms: number, occupancy: number): string[][] | undefined {
  if (!Number.isInteger(rooms) || rooms < 1 || rooms > 20 || !Number.isInteger(occupancy) || occupancy < 1 || occupancy > 20) throw new Error("Use valid room counts and occupancy before assigning guests.");
  const selected = new Set<string>();
  const entries = [...form.entries()];
  const assigned = Array.from({ length: rooms }, (_, index) => {
    const ids = entries.filter(([name]) => name.startsWith(hotelGuestPrefix(stay, index))).map(([, value]) => value).filter(value => value !== "");
    if (ids.length > occupancy) throw new Error("Selected guests exceed room occupancy.");
    return ids.map(value => {
      if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new Error("Select valid hotel guests.");
      if (selected.has(value)) throw new Error("Assign each guest once per hotel row.");
      selected.add(value); return value;
    }).sort();
  });
  return selected.size ? assigned : undefined;
}
