import {redirect} from "next/navigation";
import {getStaffIdentity} from "@/server/staff-api";
import {SupplierForeignSettlementForm} from "@/components/admin/SupplierForeignSettlementForm";
export const metadata={title:"Foreign supplier settlement",robots:{index:false,follow:false}};
export default async function Page(){const i=await getStaffIdentity();if(i.status==="signed-out")redirect("/admin/login");if(i.status!=="authenticated")return <p role="alert">Staff session could not be verified.</p>;if(!i.user.isSuperAdmin)return <p role="alert">Global finance access required.</p>;return <SupplierForeignSettlementForm username={i.user.username}/>;}
