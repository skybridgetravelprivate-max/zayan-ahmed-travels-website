"use client";

import { useRef, useState } from "react";
import { hotelGuestPrefix } from "@/lib/hotel-guests";
import { ReferenceInput } from "./ManagementWorkspace";

export function HotelRoomGuests({ stay, hotelRow, rooms, disabled }: { stay: number; hotelRow: number; rooms: string; disabled: boolean }) {
  const [slots, setSlots] = useState<Record<number, number[]>>({});
  const serial = useRef(0), count = Number(rooms);
  if (!Number.isInteger(count) || count < 1 || count > 20) return null;
  return <details className="space-y-3 rounded border border-line p-3 sm:col-span-2 xl:col-span-3"><summary>Assign guests to rooms (optional)</summary>
    <p>Guests may belong to different customer accounts in this branch. The selected billing customer pays the whole invoice. Selected guests must fit each room&apos;s occupancy.</p>
    {Array.from({ length: count }, (_, room) => <fieldset key={room} className="space-y-2 rounded border border-line p-3"><legend>Room {room + 1}</legend>
      {(slots[room] || []).map((slot, index) => <div key={slot} className="grid gap-2 sm:grid-cols-2"><ReferenceInput field={{ name: hotelGuestPrefix(stay, room) + slot, label: `Guest ${index + 1} in room ${room + 1}, hotel row ${hotelRow}`, reference: "passengers", type: "String", required: false, nullable: true }} value="" disabled={disabled} /><button type="button" disabled={disabled} className="rounded border border-line px-3 py-2" onClick={() => setSlots(prior => ({ ...prior, [room]: prior[room].filter(value => value !== slot) }))}>Remove guest {index + 1}</button></div>)}
      <button type="button" disabled={disabled || (slots[room]?.length || 0) >= 20} className="rounded border border-line px-3 py-2" onClick={() => { const id = serial.current++; setSlots(prior => ({ ...prior, [room]: [...(prior[room] || []), id] })); }}>Add guest to room {room + 1}</button>
    </fieldset>)}
  </details>;
}
