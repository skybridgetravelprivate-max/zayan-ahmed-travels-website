import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { TicketSeatBookings } from "@/components/admin/TicketSeatBookings";
export const metadata = { title: "Group seat bookings", robots: { index: false, follow: false } };
export default async function GroupSeatsPage() {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  const user = identity.user;
  if (!user.isSuperAdmin && !user.permissions.includes("ticket.view")) return <p role="alert">Ticket viewing permission is required.</p>;
  return <TicketSeatBookings username={user.username} canCreate={user.isSuperAdmin || user.permissions.includes("ticket.create")} canEdit={user.isSuperAdmin || user.permissions.includes("ticket.edit")} canReturnRefunded={user.isSuperAdmin} />;
}
