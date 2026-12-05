import { AccountingVoucherPage } from "@/components/admin/AccountingVoucherPage";

export const metadata = { title: "Cash voucher", robots: { index: false, follow: false } };
export default function VoucherPage() {
  return <AccountingVoucherPage cash />;
}
