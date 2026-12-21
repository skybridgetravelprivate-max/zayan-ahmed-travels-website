import type { ManagementModule } from "./staff-management";
import { workflowsFor } from "./staff-workflows";
export function moduleHref(key: string) {
  if (key === "supplier-credit-receipt") return "/admin/supplier-credit-receipts";
  if (key === "partial-invoice-cancellation") return "/admin/partial-invoice-cancellations";
  if (key === "customer-foreign-partial") return "/admin/foreign-partial-receipts";
  if (key === "supplier-foreign-partial") return "/admin/supplier-foreign-partials";
  if (key === "invoice-foreign-refund") return "/admin/invoice-foreign-refunds";
  if (key === "supplier-foreign-settlement") return "/admin/supplier-foreign-settlements";
  if (key === "foreign-settlement") return "/admin/foreign-settlements";
  if (key === "company-profile") return "/admin/company-profile";
  if (key === "multi-invoice") return "/admin/multi-invoice";
  if (key === "group-seat-bookings") return "/admin/group-seats";
  if (key === "new-visa-invoice") return "/admin/visa-invoices";
  if (key === "new-transport-invoice") return "/admin/transport-invoices";
  if (key === "new-hotel-invoice") return "/admin/hotel-invoices";
  if (key === "new-package-voucher") return "/admin/package-vouchers";
  if (key === "new-ticket-voucher") return "/admin/ticket-vouchers";
  if (key === "new-service-invoice") return "/admin/invoices";
  if (key === "cash-voucher") return "/admin/cash-vouchers";
  if (key === "bank-voucher") return "/admin/bank-vouchers";
  if (key === "journal-voucher") return "/admin/vouchers";
  if (key === "accounting-reports") return "/admin/reports";
  if (key === "communication-recovery") return "/admin/communications";
  if (key === "issued-ticket-invoices") return "/admin/ticket-invoices/issued";
  return key === "cms-pages"
    ? "/admin/website"
    : key === "umrah-packages"
      ? "/admin/manage/umrah-packages/catalog"
      : `/admin/manage/${key}`;
}
export function moduleCapabilities(
  module: ManagementModule,
  permissions: string[],
  superAdmin: boolean,
) {
  if (module.key === "cms-pages")
    return [
      "View website pages",
      ...(superAdmin || permissions.includes("cms.edit")
        ? ["edit drafts"]
        : []),
      ...(superAdmin || permissions.includes("cms.publish")
        ? ["publish reviewed content"]
        : []),
    ].join(" · ");
  const actions = [
    ...workflowsFor(module.key, false, permissions, superAdmin),
    ...workflowsFor(module.key, true, permissions, superAdmin),
  ];
  const parts = [
    "View and search",
    ...(module.canCreate ? ["create records"] : []),
    ...(module.canEdit ? ["edit permitted fields"] : []),
  ];
  if (actions.length)
    parts.push(...actions.map((action) => action.label.toLowerCase()));
  return parts.join(" · ");
}
export function navigationGroup(group: string) {
  return ["Travel", "Hotels", "Flights", "Transport", "Partners"].includes(
    group,
  )
    ? "Travel operations"
    : group;
}
