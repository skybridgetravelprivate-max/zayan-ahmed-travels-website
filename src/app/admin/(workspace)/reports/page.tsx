import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { AccountingReports } from "@/components/admin/AccountingReports";
import { BspStatementComparison } from "@/components/admin/BspStatementComparison";

export const metadata = { title: "Accounting reports", robots: { index: false, follow: false } };

export default async function ReportsPage({searchParams}: {searchParams: Promise<{report?: string; view?: string; accountId?: string; partyId?: string}>}) {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  if (!identity.user.isSuperAdmin) return <p role="alert">Global reports require Super Admin access.</p>;
  const query = await searchParams;
  const report = typeof query.report === "string" && /^[a-z-]{1,50}$/.test(query.report) ? query.report : "";
  const accountId = typeof query.accountId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(query.accountId) ? query.accountId : "";
  const partyId = typeof query.partyId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(query.partyId) ? query.partyId : "";
  const view = typeof query.view === "string" && ["detailed","summary"].includes(query.view) ? query.view : "basic";
  return <>{query.view === "bsp" && <BspStatementComparison />}{query.view === "visa-arrival" && <p role="status" className="mb-5 rounded border border-line p-4">Visa Arrival Report uses recorded arrival and stay details. Verify the traveller’s actual visa and travel status with the provider.</p>}<AccountingReports key={`${report}-${accountId}-${partyId}-${view}`} initialReport={report} initialAccountId={accountId} initialPartyId={partyId} initialView={view}/></>;
}
