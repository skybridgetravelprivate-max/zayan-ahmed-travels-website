import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { PackageVoucher } from "@/components/admin/PackageVoucher";
import { PackageComponentLinks } from "@/components/admin/PackageComponentLinks";
export const metadata = { title: "Package voucher", robots: { index: false, follow: false } };
export default async function PackageVoucherPage({ searchParams }: { searchParams: Promise<{ booking?: string | string[] }> }) {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  const canLink = identity.user.isSuperAdmin || identity.user.permissions.includes("umrah.edit");
  const booking = (await searchParams).booking;
  if (booking !== undefined) {
    if (typeof booking !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(booking)) return <p role="alert">Select a valid package booking.</p>;
    if (!identity.user.isSuperAdmin && !identity.user.permissions.includes("umrah.view")) return <p role="alert">Package viewing permission is required.</p>;
    return <PackageComponentLinks id={booking} canEdit={canLink} />;
  }
  if (!identity.user.isSuperAdmin && !identity.user.permissions.includes("umrah.create")) return <p role="alert">Package creation permission is required.</p>;
  return <PackageVoucher username={identity.user.username} canLink={canLink} />;
}
