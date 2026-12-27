/* eslint-disable @next/next/no-html-link-for-pages -- Full document navigation avoids the verified stale workspace router state. */
"use client";
import { usePathname, useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { StaffLogoutButton } from "./StaffSessionForm";
import { AccountingNavIcon } from "./AccountingNavIcon";
import { assanNavigation, navigationActive, type NavigationItem, type NavigationModule } from "@/lib/assan-navigation";
import { moduleHref } from "@/lib/staff-navigation";

export function StaffNavigation({ fullName, roleLabel = "Staff", modules, unavailable = false }: { fullName: string; roleLabel?: string; modules: NavigationModule[]; unavailable?: boolean }) {
  const pathname = usePathname(), query = useSearchParams(), trigger = useRef<HTMLButtonElement>(null);
  const [mobileOpen,setMobileOpen] = useState(false), [collapsed,setCollapsed] = useState(false);
  const [expanded,setExpanded] = useState<Record<string,boolean>>({});
  const sections = assanNavigation(modules);
  const active = (item: NavigationItem) => !!item.href && navigationActive(item.href,pathname,query);
  function close() { setMobileOpen(false); }
  
  return <>
    <button type="button" className="accounting-menu-toggle accounting-desktop-toggle" aria-label={collapsed ? "Expand navigation" : "Collapse navigation"} aria-expanded={!collapsed} aria-controls="staff-primary-navigation" onClick={() => setCollapsed(value => !value)}><MenuGlyph/></button>
    <button ref={trigger} type="button" className="accounting-menu-toggle accounting-mobile-toggle" aria-label={mobileOpen ? "Close navigation" : "Open navigation"} aria-expanded={mobileOpen} aria-controls="staff-primary-navigation" onClick={() => setMobileOpen(value => !value)}><MenuGlyph/></button>
    {mobileOpen && <button type="button" aria-label="Close navigation" className="accounting-menu-backdrop" onClick={close}/>}
    <aside className="accounting-sidebar" data-mobile-open={mobileOpen} data-collapsed={collapsed} onKeyDown={event => { if (event.key === "Escape" && mobileOpen) { close(); trigger.current?.focus(); } }}>
      <div className="accounting-profile">
        <div className="accounting-avatar" aria-hidden="true"><svg viewBox="0 0 64 64" fill="currentColor"><circle cx="32" cy="23" r="11"/><path d="M12 54c0-14 8-21 20-21s20 7 20 21z"/></svg></div>
        <p className="accounting-profile-name">{fullName}</p><p className="accounting-profile-role">{roleLabel}</p>
      </div>
      <nav id="staff-primary-navigation" aria-label="Staff workspace">
        {unavailable && <p role="status" className="accounting-navigation-error">Module navigation is unavailable. Reload to retry.</p>}
        {sections.map(section => <section className="accounting-menu-section" key={section.label} aria-label={section.label}>
          <h2 className={`accounting-menu-title${section.label === "Full Umrah Package" ? " accounting-menu-title-umrah" : ""}`}>{section.label === "Menu" ? <a href="/admin/manage" title="All accounting modules">{section.label}</a> : section.label}</h2>
          <ul>{section.items.map(item => <li key={item.id}>
            {item.children ? <>
              <button type="button" className="accounting-menu-link accounting-menu-summary" title={item.label} aria-label={item.label} aria-expanded={expanded[item.id] ?? item.children.some(active)} aria-controls={`navigation-${item.id}`} onClick={() => { setCollapsed(false); setExpanded(previous => ({ ...previous, [item.id]: collapsed || !(previous[item.id] ?? item.children!.some(active)) })); }}>
                <AccountingNavIcon name={item.icon}/><span className="accounting-menu-label">{item.label}</span><svg className="accounting-menu-chevron" aria-hidden="true" viewBox="0 0 16 16"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.6"/></svg>
              </button>
              <ul id={`navigation-${item.id}`} className="accounting-sub-menu" hidden={!(expanded[item.id] ?? item.children.some(active))}>{item.children.map(child => <li key={child.id}><a href={child.href} onClick={close} aria-current={active(child) ? "page" : undefined}>{child.label}</a></li>)}</ul>
            </> : item.id === "logout" ? <div className="accounting-logout"><AccountingNavIcon name="logout"/><StaffLogoutButton label="Logout" className="accounting-menu-link"/></div> : <a className="accounting-menu-link" href={item.href} title={item.label} aria-label={item.label} aria-current={active(item) ? "page" : undefined} onClick={close}><AccountingNavIcon name={item.icon}/><span className="accounting-menu-label">{item.label}</span></a>}
          </li>)}</ul>
        </section>)}
      </nav>
    </aside>
  </>;
}

export function StaffBreadcrumbs({ modules }: { modules: NavigationModule[] }) {
  const pathname = usePathname(), query = useSearchParams();
  const sections = assanNavigation(modules);
  const selectedSection = sections.find(section => section.items.some(item => item.children ? item.children.some(child => !!child.href && navigationActive(child.href,pathname,query)) : !!item.href && navigationActive(item.href,pathname,query)));
  const selected = selectedSection?.items.find(item => item.children ? item.children.some(child => !!child.href && navigationActive(child.href,pathname,query)) : !!item.href && navigationActive(item.href,pathname,query));
  const selectedModule = modules.find(item => pathname === moduleHref(item.key) || pathname.startsWith(moduleHref(item.key) + "/"));
  const title = pathname === "/admin" ? "Overview" : selected?.label || selectedModule?.title || (pathname === "/admin/manage" ? "All modules" : "Workspace");
  return <nav aria-label="Breadcrumb" className="accounting-page-banner"><p className="accounting-page-title">{title}</p><ol className="flex flex-wrap items-center gap-2"><li><a href="/admin">Zayan Ahmed Travels</a></li><li aria-hidden="true">›</li>{selectedSection && pathname !== "/admin" && <><li>{selectedSection.label}</li><li aria-hidden="true">›</li></>}<li aria-current="page">{title}</li></ol></nav>;
}

function MenuGlyph() { return <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 6h18M3 12h18M3 18h18"/></svg>; }
