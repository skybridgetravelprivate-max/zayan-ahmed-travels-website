import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { TicketGroupItinerary } from "@/components/admin/TicketGroupItinerary";
export const metadata = { title: "Group flight itinerary", robots: { index: false, follow: false } };
export default async function GroupItineraryPage({ searchParams }: { searchParams: Promise<{ group?: string }> }) {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  const user = identity.user, params = await searchParams, groupId = params.group || "";
  if (!user.isSuperAdmin && !user.permissions.includes("ticket.view")) return <p role="alert">Ticket viewing permission is required.</p>;
  if (typeof groupId !== "string" || (groupId && !/^[A-Za-z0-9_-]{1,100}$/.test(groupId))) return <p role="alert">Select a valid group from inventory.</p>;
  return <TicketGroupItinerary username={user.username} groupId={groupId} canEdit={user.isSuperAdmin || user.permissions.includes("ticket.edit")} />;
}
