import {redirect} from "next/navigation";
import {getStaffIdentity} from "@/server/staff-api";
import {InvoiceForeignRefundForm} from "@/components/admin/InvoiceForeignRefundForm";
export const metadata={title:"Foreign invoice refund",robots:{index:false,follow:false}};
export default async function Page(){const i=await getStaffIdentity();if(i.status==="signed-out")redirect("/admin/login");if(i.status!=="authenticated")return <p role="alert">Staff session unavailable.</p>;if(!i.user.isSuperAdmin)return <p role="alert">Global finance access required.</p>;return <InvoiceForeignRefundForm username={i.user.username}/>;}
