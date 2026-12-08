import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { TransportInvoice } from "@/components/admin/TransportInvoice";
export const metadata = { title: "Transport invoice", robots: { index: false, follow: false } };
export default async function TransportInvoicePage() {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  if (!identity.user.isSuperAdmin && !identity.user.permissions.includes("transport.create")) return <p role="alert">Transport creation permission is required.</p>;
  return <TransportInvoice username={identity.user.username} canCancel={identity.user.isSuperAdmin} />;
}
