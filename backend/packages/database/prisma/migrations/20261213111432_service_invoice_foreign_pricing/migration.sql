BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- Existing invoices retain SQL NULL and their existing values and permissions.
ALTER TABLE "ServiceInvoice" ADD COLUMN     "foreignPricing" JSONB;

ALTER TABLE "ServiceInvoice" ADD CONSTRAINT "ServiceInvoice_foreign_pricing_shape" CHECK (
  "foreignPricing" IS NULL OR (
    "kind" = 'GENERAL'
    AND jsonb_typeof("foreignPricing") = 'object'
    AND "foreignPricing" ->> 'version' = '1'
    AND "foreignPricing" ->> 'baseCurrency' = 'PKR'
    AND "foreignPricing" ->> 'rounding' = 'HALF_UP'
    AND jsonb_typeof("foreignPricing" -> 'buying') = 'object'
    AND jsonb_typeof("foreignPricing" -> 'selling') = 'object'
    AND ("foreignPricing" #>> '{buying,baseAmount}')::numeric = "cost"
    AND ("foreignPricing" #>> '{selling,baseAmount}')::numeric = "sellingPrice"
    AND "tax" = 0 AND "discount" = 0
  ) IS TRUE
);
COMMIT;
