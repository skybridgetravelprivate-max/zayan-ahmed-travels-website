import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  getStaffIdentity,
  getStaffModules,
  staffRequest,
} from "@/server/staff-api";
import { assanNavigation, workspaceNavigationModules } from "@/lib/assan-navigation";
import { accountingModules } from "@/lib/accounting-workspace";
import { AccountingDashboard } from "@/components/admin/AccountingDashboard";
import { AccountingNavIcon } from "@/components/admin/AccountingNavIcon";
export const metadata: Metadata = {
  title: "Staff dashboard",
  robots: { index: false, follow: false },
};
type Summary = {
  generatedAt: string;
  timeZone: string;
  scope: string;
  period: { start: string; endExclusive: string };
  metrics: {
    key: string;
    label: string;
    value: number | null;
    basis: string;
  }[];
};
export default async function StaffDashboard() {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated")
    return (
      <section role="alert">
        <h1 className="text-2xl font-bold">Staff workspace unavailable</h1>
        <p className="mt-3">We could not verify your session.</p>
        <Link href="/admin" className="underline">
          Retry
        </Link>
      </section>
    );
  const { user } = identity;
  let modules: Awaited<ReturnType<typeof getStaffModules>> | null = null,
    summary: Summary | null = null;
  try {
    modules = accountingModules(await getStaffModules());
  } catch {
    /* Unavailable is not an empty catalogue. */
  }
  const canViewSummary =
    user.isSuperAdmin || user.permissions.includes("dashboard.view");
  if (canViewSummary)
    try {
      const response = await staffRequest("/api/v1/dashboard/operations");
      if (response?.ok) {
        const value = await response.json();
        if (
          typeof value.timeZone === "string" &&
          typeof value.scope === "string" &&
          value.period?.start &&
          Array.isArray(value.metrics)
        )
          summary = value;
      }
    } catch {
      /* Preserve an honest unavailable state. */
    }
  const date = summary
    ? new Intl.DateTimeFormat("en-PK", {
        timeZone: summary.timeZone,
        dateStyle: "medium",
      })
    : null;
  const navigation = modules ? assanNavigation(workspaceNavigationModules(modules,user)) : [];
  const vouchers = navigation.find(section => section.label === "Vouchers")?.items || [];
  const quick = ["entry-voucher","cash-voucher","general-invoice","quick-invoice","ticket-invoice","hotel-invoice","visa-invoice","transport-invoice"].flatMap(id => {
    if(id === "cash-voucher") return user.isSuperAdmin ? [{id,label:"Cash Voucher",children:[{id:"cash-add",label:"Add",href:"/admin/cash-vouchers"},{id:"cash-view",label:"View",href:"/admin/voucher-history?type=CASH"}]}] : [];
    const item = vouchers.find(item => item.id === id);
    return item ? [{id:item.id,label:["general-invoice","quick-invoice"].includes(item.id) ? item.label : item.label.replace(" Invoice", ""),children:item.children?.slice(0,2).map((child,index)=>({id:child.id,label:index ? "View" : "Add",href:index && item.id === "entry-voucher" && user.isSuperAdmin ? "/admin/voucher-history?type=JOURNAL" : child.href})) || []}] : [];
  });
  return (
    <section>
      <header className="sr-only">
        <h1 className="uppercase">Overview</h1>
        <p className="text-sm text-muted">Zayan Ahmed Travels / Accounts</p>
      </header>
      <AccountingDashboard isSuperAdmin={user.isSuperAdmin} activity={canViewSummary ? (
        <section aria-labelledby="operational-summary" className="accounting-activity">
          <h2
            id="operational-summary"
            className="text-xl font-semibold text-zayan-blue"
          >
            Today&apos;s activity
          </h2>
          {summary ? (
            <>
              <p className="accounting-basis">
                Scheduled records · {summary.scope} · {date!.format(new Date(summary.generatedAt))} ({summary.timeZone}).
              </p>
              <div className="accounting-activity-grid">
                {summary.metrics
                  .filter((metric) => metric.value !== null && metric.key !== "leads")
                  .map((metric) => (
                    <article
                      key={metric.key}
                      className="accounting-activity-tile"
                    >
                      <AccountingNavIcon name={metric.key === "flights" ? "ticket" : metric.key === "transport" ? "transport" : "logout"}/>
                      <h3 className="text-crm-label font-semibold text-zayan-blue">
                        {metric.label}
                      </h3>
                      <p className="crm-figures mt-2 font-crm-data text-crm-balance font-bold">
                        {Number.isSafeInteger(metric.value)
                          ? metric.value
                          : "Unavailable"}
                      </p>
                      <p className="sr-only">{metric.basis}</p>
                    </article>
                  ))}
              </div>
            </>
          ) : (
            <p role="status" className="mt-3 rounded-xl border border-line p-4">
              Summary is temporarily unavailable.{" "}
              <Link href="/admin" className="underline">
                Reload to retry
              </Link>
              .
            </p>
          )}
        </section>
) : null} quick={
<section aria-labelledby="quick-work" className="accounting-quick-actions">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="quick-work" className="text-xl font-semibold text-zayan-blue">
            Quick actions
          </h2>
          <Link
            href="/admin/manage"
            className="min-h-11 rounded-lg border border-line px-4 py-3 text-sm font-semibold"
          >
            All accounting modules
          </Link>
        </div>
        {modules === null ? (
          <p role="status" className="mt-3">
            Your module list is unavailable. Reload to retry.
          </p>
        ) : !modules.length ? (
          <p className="mt-3">
            No modules are assigned to this account. Contact your administrator.
          </p>
        ) : (
          <div className="accounting-quick-grid">
            {quick.map(item => <article key={item.id} className="accounting-quick-action"><h3>{item.label}</h3><div className="mt-3 flex flex-wrap gap-4">{item.children.map(child => <a key={child.id} className="underline" href={child.href}>{child.label}</a>)}</div></article>)}

          </div>
        )}
      </section>
} />

      <footer className="mt-8 flex flex-wrap items-center gap-4 border-t border-line pt-5 text-sm text-muted">
        <span>Signed in as {user.username}</span>
        <Link href="/" className="min-h-11 py-3 underline">
          View public website
        </Link>
      </footer>
    </section>
  );
}
