import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { CompanyProfile } from "@/components/admin/CompanyProfile";

export const metadata = { title: "Company profile", robots: { index: false, follow: false } };

export default async function CompanyProfilePage() {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  if (!identity.user.isSuperAdmin && !identity.user.permissions.includes("settings.manage")) return <p role="alert">Company profile requires settings management permission.</p>;
  return <CompanyProfile />;
}
