BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- Prisma-generated nullable column; unquoted historical postings stay NULL.
ALTER TABLE "JournalLine" ADD COLUMN "foreignPricing" JSONB;
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_foreign_pricing_shape" CHECK (
  "foreignPricing" IS NULL OR (
    jsonb_typeof("foreignPricing") = 'object'
    AND "foreignPricing" ->> 'version' = '1'
    AND "foreignPricing" ->> 'action' IN ('MULTIPLY','DIVIDE')
    AND "foreignPricing" ->> 'currency' IN ('PKR','SAR','AED','USD','GBP','QTR','INR')
    AND ("foreignPricing" ->> 'amount')::numeric > 0
    AND ("foreignPricing" ->> 'roe')::numeric > 0
    AND ("foreignPricing" ->> 'baseAmount')::numeric = "debit" + "credit"
    AND (("debit" > 0 AND "credit" = 0) OR ("credit" > 0 AND "debit" = 0))
  ) IS TRUE
);
COMMIT;
