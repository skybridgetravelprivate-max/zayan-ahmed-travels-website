import { redirect } from "next/navigation";
import { getStaffIdentity, getStaffModules } from "@/server/staff-api";
import { moduleHref } from "@/lib/staff-navigation";
import { AccountDirectory } from "@/components/admin/AccountDirectory";
export const metadata = {title: "Accounts", robots: {index:false,follow:false}};
export default async function AccountsPage() {
 const identity = await getStaffIdentity();
 if(identity.status === "signed-out") redirect("/admin/login");
 if(identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
 const keys = ["customers","suppliers","agents","chart-of-accounts","cash-accounts","bank-accounts"];
 let modules: Awaited<ReturnType<typeof getStaffModules>>;
 try { modules = await getStaffModules(); } catch {return <p role="alert">Accounts could not be loaded. Reload to retry.</p>;}
 const accounts = modules.filter(module => keys.includes(module.key));
 if (identity.user.isSuperAdmin) return <section className="space-y-5"><h1 className="text-3xl font-bold text-zayan-blue">Head wise accounts</h1><AccountDirectory/><details><summary className="cursor-pointer font-semibold">Manage account records</summary><div className="accounting-module-grid">{accounts.map(module => <a key={module.key} href={moduleHref(module.key)} className="accounting-module-card">{module.title}</a>)}</div></details></section>;
 return <section><h1 className="text-3xl font-bold text-zayan-blue">Accounts</h1><div className="accounting-module-grid">{accounts.map(module => <a key={module.key} href={moduleHref(module.key)} className="accounting-module-card">{module.title}</a>)}</div>{!accounts.length && <p>No accounts are available with your current permissions.</p>}</section>;
}
