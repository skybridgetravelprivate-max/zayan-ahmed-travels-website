import { canonicalMoney } from "./staff-management";

/** Shared PKR form arithmetic. Never pass monetary cents through Number. */
export const moneyCents = (text: string) => BigInt(canonicalMoney(text || "0").replace(".", ""));
export const formatMoneyCents = (value: bigint) => {
  const absolute = value < BigInt(0) ? -value : value;
  return `${value < BigInt(0) ? "-" : ""}${absolute / BigInt(100)}.${String(absolute % BigInt(100)).padStart(2, "0")}`;
};
