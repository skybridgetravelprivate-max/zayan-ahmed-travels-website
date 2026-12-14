BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';
ALTER TABLE "TransportBooking" ADD COLUMN "foreignPricing" JSONB;
ALTER TABLE "TransportBooking" ADD CONSTRAINT "TransportBooking_foreignPricing_shape" CHECK (
 "foreignPricing" IS NULL OR
 (jsonb_typeof("foreignPricing")='object' AND "foreignPricing"->>'version'='1'
  AND "foreignPricing"->>'baseCurrency'='PKR'
  AND ("foreignPricing"->'buying'->>'baseAmount')::numeric="cost"
  AND ("foreignPricing"->'selling'->>'baseAmount')::numeric="sellingPrice") IS TRUE
);
COMMIT;
