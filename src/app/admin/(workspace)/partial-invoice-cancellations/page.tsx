import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { PartialInvoiceCancellationForm } from "@/components/admin/PartialInvoiceCancellationForm";
export const metadata = { title: "Invoice cancellation and collected refund", robots: { index: false, follow: false } };
export default async function Page() { const i = await getStaffIdentity(); if (i.status === "signed-out") redirect("/admin/login"); if (i.status !== "authenticated") return <p role="alert">Staff session unavailable.</p>; if (!i.user.isSuperAdmin) return <p role="alert">Global finance access required.</p>; return <PartialInvoiceCancellationForm username={i.user.username}/>; }
