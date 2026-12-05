import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { HotelInvoice } from "@/components/admin/HotelInvoice";
export const metadata = { title: "Hotel invoice", robots: { index: false, follow: false } };
export default async function HotelInvoicePage() {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  if (!identity.user.isSuperAdmin && !identity.user.permissions.includes("hotel.booking")) return <p role="alert">Hotel booking permission is required.</p>;
  return <HotelInvoice username={identity.user.username} />;
}
