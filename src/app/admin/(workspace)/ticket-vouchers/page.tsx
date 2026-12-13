import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { TicketVoucher } from "@/components/admin/TicketVoucher";
export const metadata = { title: "Multi-ticket voucher", robots: { index: false, follow: false } };
export default async function TicketVoucherPage({ searchParams }: { searchParams: Promise<{ seatBookingId?: string | string[] }> }) {
  const query = await searchParams;
  if (query.seatBookingId !== undefined && (typeof query.seatBookingId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(query.seatBookingId))) return <p role="alert">Invalid seat allocation reference.</p>;
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  if (!identity.user.isSuperAdmin && !identity.user.permissions.includes("ticket.create")) return <p role="alert">Ticket issuance permission is required.</p>;
  return <TicketVoucher username={identity.user.username} seatBookingId={query.seatBookingId} />;
}
