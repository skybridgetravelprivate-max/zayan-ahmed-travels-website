import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { ForeignPartialForm } from "@/components/admin/ForeignPartialForm";
export const metadata = { title: "Partial foreign customer receipt", robots: { index: false, follow: false } };
export default async function Page() {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  if (!identity.user.isSuperAdmin) return <p role="alert">Global finance access required.</p>;
  return <ForeignPartialForm key="customer" username={identity.user.username} kind="customer" />;
}
