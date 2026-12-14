import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { ForeignSettlementForm } from "@/components/admin/ForeignSettlementForm";

export const metadata = { title: "Foreign customer settlement", robots: { index: false, follow: false } };
export default async function ForeignSettlementPage() {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  if (!identity.user.isSuperAdmin) return <p role="alert">Foreign settlement requires Super Admin finance access.</p>;
  return <ForeignSettlementForm username={identity.user.username} />;
}
