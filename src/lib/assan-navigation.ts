import { moduleHref } from "./staff-navigation";
import { accountingModules } from "./accounting-workspace";

export type NavigationModule = { key: string; title: string; group: string; canCreate?: boolean };
export type NavigationItem = { id: string; label: string; icon: string; href?: string; children?: NavigationItem[]; requires?: string[]; create?: boolean };
export type NavigationSection = { label: string; items: NavigationItem[] };
const link = (id: string, label: string, href: string, requires: string[], icon = "document"): NavigationItem => ({ id, label, href, requires, icon });
const report = (id: string, label: string, key: string, icon = "report", view = "") => link(id, label, `/admin/reports?report=${key}${view ? `&view=${view}` : ""}`, ["accounting-reports"], icon);
const group = (id: string, label: string, children: NavigationItem[], icon = "document"): NavigationItem => ({ id, label, children, icon });

/** Labels/order measured on the authenticated Assan sidebar. Targets stay in our CRM. */
export const ASSAN_NAVIGATION: NavigationSection[] = [
  { label: "Menu", items: [
    link("home", "Home", "/admin", [], "home"),
    link("accounts", "Accounts", "/admin/accounts", ["customers", "suppliers", "chart-of-accounts", "bank-accounts"], "accounts"),
    link("chart", "Chart Of Accounts", "/admin/manage/chart-of-accounts", ["chart-of-accounts"], "chart"),
    group("trial-balance", "Trial Balance", [report("full-trial", "Full Trial Balance", "trial-balance"), report("head-trial", "Head Wise", "head-wise-trial-balance"), report("period-trial", "Period Wise", "period-trial-balance")]),
    report("balance-sheet", "Balance Sheet", "balance-sheet", "document"),
    report("cash-flow", "Daily Cash Flow", "daily-cash-flow", "cash"),
    report("bank-flow", "Daily Bank Flow", "daily-bank-flow", "bank"),
  ] },
  { label: "Vouchers", items: [
    group("entry-voucher", "Entry Voucher", [link("entry-add", "Add", "/admin/vouchers", ["journal-voucher"]), link("entry-all", "View All", "/admin/manage/journals", ["journals"]), link("journal-add", "Add JV", "/admin/vouchers", ["journal-voucher"]), link("journal-all", "View All JV", "/admin/voucher-history?type=JOURNAL", ["journal-voucher"]), link("cash-add", "Add CV", "/admin/cash-vouchers", ["cash-voucher"]), link("cash-all", "View All CV", "/admin/voucher-history?type=CASH", ["cash-voucher"])]),
    group("general-invoice", "General Invoice", [link("general-add", "Entry Invoice", "/admin/invoices", ["new-service-invoice"]), link("general-all", "View All Invoice", "/admin/invoices?view=history#invoice-history", ["new-service-invoice"])]),
    group("quick-invoice", "Quick Invoice", [link("quick-add", "Entry Invoice", "/admin/invoices?mode=quick", ["new-service-invoice"]), link("quick-all", "View All Invoice", "/admin/invoices?mode=quick&view=history#invoice-history", ["new-service-invoice"])]),
    group("ticket-invoice", "Ticket Invoice", [link("ticket-add", "Full Ticket", "/admin/ticket-vouchers", ["new-ticket-voucher"]), link("ticket-all", "All F.Ticket", "/admin/ticket-invoices/issued?status=ISSUED", ["tickets"]), link("ticket-refunds", "All R.Ticket", "/admin/ticket-invoices/issued?status=REFUNDED", ["tickets"])]),
    group("hotel-invoice", "Hotel Invoice", [link("hotel-add", "Entry H.Invoice", "/admin/hotel-invoices", ["new-hotel-invoice"]), link("hotel-all", "View All H.Invoice", "/admin/manage/hotel-bookings", ["hotel-bookings"])]),
    group("visa-invoice", "Visa Invoice", [link("visa-add", "Entry V.Invoice", "/admin/visa-invoices", ["new-visa-invoice"]), link("visa-all", "View All V.Invoice", "/admin/visa-invoices?view=history#invoice-history", ["new-visa-invoice"])]),
    group("transport-invoice", "Transport Invoice", [link("transport-add", "Entry T.Invoice", "/admin/transport-invoices", ["new-transport-invoice"]), link("transport-all", "View All T.Invoice", "/admin/manage/transport-bookings", ["transport-bookings"])]),
    group("package-entry", "Package Entry", [link("package-add", "Add PV", "/admin/package-vouchers", ["new-package-voucher"]), link("package-all", "View All PV's", "/admin/manage/umrah-bookings", ["umrah-bookings"])]),
    link("multi-invoice", "Multi Invoice", "/admin/multi-invoice", ["multi-invoice"], "invoices"),
  ] },
  { label: "Full Umrah Package", items: [group("umrah-package", "Umrah Package", [link("umrah-add", "Add Package", "/admin/package-vouchers?type=umrah", ["new-package-voucher"]), link("umrah-all", "View All", "/admin/manage/umrah-bookings?type=umrah", ["umrah-bookings"])], "package")] },
  { label: "Reports", items: [
    report("monthly-profit-loss", "Monthly Profit & Loss", "monthly-profit-loss", "chart"),
    report("daily-sale", "Daily Sale Report", "daily-sale"),
    report("today-activities", "Today Activities", "voucher-activity"),
    report("consultant-report", "Consultant Report", "consultant-activity"),
    report("sale-report", "Sale Report", "customer-invoices", "invoices"),
    report("bsp-report", "BSP Report", "gds-tickets", "document", "bsp"),
    report("upcoming-flights", "Upcoming Flights", "upcoming-flights", "ticket"),
    report("airline-report", "Airline Report", "airline-ledger", "ticket"),
    report("gds-report", "GDS Report", "gds-tickets", "ticket"),
    report("nearby-checkin", "Nearby Check Inn", "ksa-arrival", "hotel"),
    report("nearby-checkout", "Nearby Check Out", "ksa-departure", "hotel"),
    report("visa-arrival", "Visa Arrival Report", "ksa-arrival", "visa", "visa-arrival"),
    report("nearby-transport", "Nearby Transport", "nearby-transport", "transport"),
  ] },
  { label: "Admins", items: [
    link("create-user", "Create User", "/admin/manage/users?action=new-user#new-user", ["users"], "user"),
    link("all-users", "All Users", "/admin/manage/users", ["users"], "users"),
    { ...link("consultant-add", "Add Consultant", "/admin/manage/consultants?action=create", ["consultants"], "user"), create: true },
    link("shirka", "Shirka", "/admin/manage/shirka", ["shirka"], "user"),
  ] },
  { label: "Settings", items: [
    link("company-profile", "Company Profile", "/admin/company-profile", ["company-profile"], "company"),
    { ...link("bank-add", "Add Bank", "/admin/manage/bank-accounts?action=create", ["bank-accounts"], "bank"), create: true },
    link("change-password", "Change Password", "/admin/change-password", [], "key"),
    { id: "logout", label: "Logout", icon: "logout" },
  ] },
];

export function assanNavigation(modules: NavigationModule[]): NavigationSection[] {
  const permitted = new Map(modules.map(m => [m.key, m]));
  const visible = (item: NavigationItem): NavigationItem | null => {
    if (item.children) { const children = item.children.map(visible).filter((x): x is NavigationItem => x !== null); return children.length ? { ...item, children } : null; }
    if (item.requires?.length && !item.requires.some(key => permitted.has(key) && (!item.create || permitted.get(key)?.canCreate))) return null;
    return item;
  };
  return ASSAN_NAVIGATION.map(section => ({ ...section, items: section.items.map(visible).filter((x): x is NavigationItem => x !== null) })).filter(section => section.items.length);
}

export function navigationActive(href: string, pathname: string, query: { get(name: string): string | null }) {
  const url = new URL(href, "https://workspace.invalid");
  if (pathname !== url.pathname) return false;
  const keys = ["action","mode","type","status","report","view"];
  return keys.every(key => (url.searchParams.get(key) || null) === (query.get(key) || null));
}

export function workspaceNavigationModules(modules: NavigationModule[], user: { permissions: string[]; isSuperAdmin: boolean }): NavigationModule[] {
  const links: NavigationModule[] = accountingModules(modules);
  const add = (allowed: boolean, key: string, title: string, group: string) => { if (allowed) links.push({ key, title, group }); };
  const superAdmin = user.isSuperAdmin, permission = (key: string) => superAdmin || user.permissions.includes(key);
  add(permission("settings.manage"), "company-profile", "Company profile", "Setup");
  for (const [key,title] of [["accounting-reports","Reports"],["multi-invoice","Combined customer invoices"],["journal-voucher","New journal voucher"],["cash-voucher","New cash voucher"],["bank-voucher","New bank voucher"],["supplier-foreign-settlement","Foreign supplier settlement"],["supplier-foreign-partial","Partial foreign supplier payment"],["customer-foreign-partial","Partial foreign customer receipt"],["invoice-foreign-refund","Foreign invoice refund"],["supplier-credit-receipt","Supplier money returned"],["partial-invoice-cancellation","Cancel invoice / return collected money"],["foreign-settlement","Foreign customer settlement"],["new-visa-invoice","New visa invoice"],["new-service-invoice","New general / quick invoice"]]) add(superAdmin,key,title,"Vouchers");
  for (const [access,key,title,group] of [["ticket.create","new-ticket-voucher","New multi-ticket voucher","Travel invoices"],["ticket.view","group-seat-bookings","Group seat bookings","Group tickets"],["transport.create","new-transport-invoice","New transport invoice","Travel invoices"],["hotel.booking","new-hotel-invoice","New hotel invoice","Travel invoices"],["umrah.create","new-package-voucher","New package voucher","Packages"],["ticket.view","issued-ticket-invoices","Issued ticket invoices","Travel invoices"]]) add(permission(access),key,title,group);
  add(true,"communication-recovery","Communication recovery","Administration");
  return links;
}

/** Secondary tools remain discoverable by search without changing reference menu order. */
export function additionalNavigation(modules: NavigationModule[]): NavigationItem[] {
  return modules.map(m => ({ id: `tool-${m.key}`, label: m.title, icon: "document", href: moduleHref(m.key) }));
}
