import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { AccountingReports } from "@/components/admin/AccountingReports";

export const metadata = { title: "Accounting reports", robots: { index: false, follow: false } };

export default async function ReportsPage({searchParams}: {searchParams: Promise<{report?: string; view?: string}>}) {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  if (!identity.user.isSuperAdmin) return <p role="alert">Global reports require Super Admin access.</p>;
  const query = await searchParams;
  const report = typeof query.report === "string" && /^[a-z-]{1,50}$/.test(query.report) ? query.report : "";
  return <>{query.view === "bsp" && <p role="status" className="mb-5 rounded border border-line p-4">BSP Report shows recorded GDS ticket sales. Airline BSP reconciliation is not connected.</p>}{query.view === "visa-arrival" && <p role="status" className="mb-5 rounded border border-line p-4">Visa Arrival Report uses recorded arrival and stay details. Verify the traveller’s actual visa and travel status with the provider.</p>}<AccountingReports initialReport={report}/></>;
}
