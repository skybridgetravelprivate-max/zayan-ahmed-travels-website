BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';
-- Generated from the preceding eight-migration Prisma schema.
ALTER TABLE "ServiceInvoiceLine" ADD COLUMN "foreignPricing" JSONB;
ALTER TABLE "ServiceInvoiceLine" ADD CONSTRAINT "ServiceInvoiceLine_foreignPricing_shape" CHECK (
 "foreignPricing" IS NULL OR
 (jsonb_typeof("foreignPricing")='object' AND "foreignPricing"->>'version'='1'
  AND "foreignPricing"->>'baseCurrency'='PKR' AND "qty"=1
  AND ("foreignPricing"->'buying'->>'baseAmount')::numeric="unitCost"
  AND ("foreignPricing"->'selling'->>'baseAmount')::numeric="unitPrice"
  AND "amount"="unitPrice") IS TRUE
);
COMMIT;
