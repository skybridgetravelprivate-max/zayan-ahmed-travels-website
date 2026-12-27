import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { ManualVoucherHistory } from "@/components/admin/ManualVoucherHistory";
export const metadata = { title: "Voucher history", robots: { index: false, follow: false } };
export default async function Page({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  if (!identity.user.isSuperAdmin) return <p role="alert">Global voucher history requires Super Admin access.</p>;
  const query = await searchParams;
  const type = typeof query.type === "string" && ["ALL","JOURNAL","CASH","BANK","LEGACY"].includes(query.type) ? query.type : "ALL";
  return <ManualVoucherHistory key={type} initialType={type} />;
}
