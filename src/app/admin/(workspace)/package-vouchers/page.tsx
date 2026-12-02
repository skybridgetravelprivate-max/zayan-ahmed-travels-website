import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { PackageVoucher } from "@/components/admin/PackageVoucher";
export const metadata = { title: "Package voucher", robots: { index: false, follow: false } };
export default async function PackageVoucherPage() {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  if (!identity.user.isSuperAdmin && !identity.user.permissions.includes("umrah.create")) return <p role="alert">Package creation permission is required.</p>;
  return <PackageVoucher username={identity.user.username} />;
}
