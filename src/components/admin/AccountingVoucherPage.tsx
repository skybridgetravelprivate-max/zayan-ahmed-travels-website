import { redirect } from "next/navigation";
import { getStaffIdentity } from "@/server/staff-api";
import { JournalVoucher } from "./JournalVoucher";

/** One authorization boundary for the existing voucher entry pages. */
export async function AccountingVoucherPage({ cash = false, bank = false }: { cash?: boolean; bank?: boolean }) {
  const identity = await getStaffIdentity();
  if (identity.status === "signed-out") redirect("/admin/login");
  if (identity.status !== "authenticated") return <p role="alert">Staff session could not be verified.</p>;
  if (!identity.user.isSuperAdmin) return <p role="alert">{bank ? "Bank voucher" : cash ? "Cash voucher" : "Journal"} posting requires Super Admin access.</p>;
  return <JournalVoucher cash={cash} bank={bank} username={identity.user.username} />;
}
