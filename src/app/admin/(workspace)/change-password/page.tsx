import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { ChangeStaffPassword } from "@/components/admin/ChangeStaffPassword";
export const metadata = {title:"Change Password",robots:{index:false,follow:false}};
export default async function ChangePasswordPage() {
 const identity=await getStaffIdentity();
 if(identity.status === "signed-out") redirect("/admin/login");
 if(identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
 return <section><h1 className="text-3xl font-bold text-zayan-blue">Change Password</h1><ChangeStaffPassword/></section>;
}
