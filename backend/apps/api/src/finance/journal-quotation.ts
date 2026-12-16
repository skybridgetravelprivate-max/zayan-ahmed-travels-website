import { foreignLinePricing, type ForeignPriceSide } from "../../../../packages/config/foreign-pricing.cjs";

export const journalForeignSide = (side?: ForeignPriceSide) => side ? foreignLinePricing({ currency: side.currency, amount: side.amount, roe: side.roe, action: "MULTIPLY" }) : undefined;
