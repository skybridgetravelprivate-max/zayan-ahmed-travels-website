BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- Prisma-generated additive column; existing ticket rows remain NULL.
ALTER TABLE "TicketSale" ADD COLUMN "foreignPricing" JSONB;
ALTER TABLE "TicketSale" ADD CONSTRAINT "TicketSale_foreign_pricing_shape" CHECK (
  "foreignPricing" IS NULL OR (
    jsonb_typeof("foreignPricing") = 'object'
    AND "foreignPricing" ->> 'version' = '1'
    AND "foreignPricing" ->> 'baseCurrency' = 'PKR'
    AND "foreignPricing" ->> 'rounding' = 'HALF_UP'
    AND jsonb_typeof("foreignPricing" -> 'buying') = 'object'
    AND jsonb_typeof("foreignPricing" -> 'selling') = 'object'
    AND ("foreignPricing" #>> '{buying,baseAmount}')::numeric = "cost"
    AND ("foreignPricing" #>> '{selling,baseAmount}')::numeric = "net"
    AND "currency" = 'PKR' AND "exchangeRate" = 1
  ) IS TRUE
);
COMMIT;
