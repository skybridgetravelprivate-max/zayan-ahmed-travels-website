/* eslint-disable @next/next/no-html-link-for-pages -- Full document navigation avoids the verified stale workspace router state. */
import {getWebsiteSettings} from "@/server/website-content";
import Link from "next/link";
import { cookies } from "next/headers";
import { WorkspaceTheme, WorkspaceThemeToggle } from "@/components/admin/WorkspaceTheme";
import { redirect } from "next/navigation";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import {
  StaffNavigation,
  StaffBreadcrumbs,
} from "@/components/admin/StaffNavigation";
import { getStaffIdentity, getStaffModules } from "@/server/staff-api";
import "./crm-typography.css";
import "./accounting-workspace.css";
import { workspaceNavigationModules } from "@/lib/assan-navigation";

const inter = localFont({
  src: "../../fonts/inter-variable.woff2",
  variable: "--font-crm-inter",
  weight: "100 900",
  display: "swap",
});

const mono = localFont({
  src: "../../fonts/jetbrains-mono-regular.woff2",
  variable: "--font-crm-mono",
  weight: "400",
  display: "swap",
  preload: false,
});

const typography = `${inter.variable} ${mono.variable} crm-type font-crm-ui text-crm-body`;

export default async function StaffWorkspaceLayout({
  children,
}: {
  children: ReactNode;
}) {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") {
    return (
      <section className={`${typography} mx-auto max-w-3xl px-4 py-12`}>
        <h1 className="text-crm-title font-bold text-zayan-blue">
          Staff workspace unavailable
        </h1>
        <p className="mt-3 text-muted">
          We could not verify your session. Please try again.
        </p>
        <Link href="/admin" className="mt-4 inline-block underline">
          Retry
        </Link>
      </section>
    );
  }

  const { user } = identity;
  const initialTheme = (await cookies()).get("zat_workspace_theme")?.value === "dark" ? "dark" : "light";
  let modules: Awaited<ReturnType<typeof getStaffModules>> = [],
    unavailable = false;
  try {
    modules = await getStaffModules();
  } catch {
    unavailable = true;
  }
  const websiteSettings=await getWebsiteSettings();
  const links = workspaceNavigationModules(modules, user);
  return (
    <WorkspaceTheme websiteTheme={websiteSettings.theme} initialTheme={initialTheme} className={`${typography} accounting-workspace`}>
      <header className="accounting-topbar">
        <a href="/admin" className="accounting-brand" aria-label="Zayan Accounts"><svg aria-hidden="true" viewBox="0 0 32 40" width="32" height="40" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="23" height="32" rx="3"/><path d="M8 9h13M8 14h13M8 20h5M18 20h3M8 26h5M18 26h3"/></svg><span className="accounting-brand-words">Zayan<strong>Accounts</strong></span></a>
        <a href="/admin/manage" className="accounting-header-modules" aria-label="All accounting modules"><svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/></svg><span>Search modules</span></a>
        <WorkspaceThemeToggle />
        <span className="accounting-user-name">{user.fullName}</span>
      </header>
      <a
        href="#staff-content"
        className="sr-only z-50 rounded-lg bg-zayan-blue p-3 font-semibold text-white focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to workspace content
      </a>
      <StaffNavigation
        fullName={user.fullName}
        roleLabel={user.isSuperAdmin ? "Super Admin" : user.roleNames[0] || "Staff"}
        modules={links}
        unavailable={unavailable}
      />
      <div id="staff-content" tabIndex={-1} className="accounting-content min-w-0 outline-none">
        <StaffBreadcrumbs modules={links} />
        {children}
      </div>
    </WorkspaceTheme>
  );
}
