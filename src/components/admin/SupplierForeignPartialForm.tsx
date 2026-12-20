"use client";
import { ForeignPartialForm } from "./ForeignPartialForm";
export function SupplierForeignPartialForm({ username }: { username: string }) {
  return <ForeignPartialForm key="supplier" username={username} kind="supplier" />;
}
