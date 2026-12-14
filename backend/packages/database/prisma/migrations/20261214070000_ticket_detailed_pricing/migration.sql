BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';
-- Generated from the preceding seven-migration Prisma schema; old tickets stay NULL.
ALTER TABLE "TicketSale" ADD COLUMN "ticketPricing" JSONB;
ALTER TABLE "TicketSale" ADD CONSTRAINT "TicketSale_ticketPricing_shape" CHECK (
 "ticketPricing" IS NULL OR
 (jsonb_typeof("ticketPricing") = 'object' AND "ticketPricing"->>'version' = '1'
  AND "ticketPricing"->>'basis' = 'REVIEWED_PRICE_ADJUSTMENTS'
  AND "foreignPricing" IS NOT NULL AND "currency" = 'PKR'
  AND "ticketPricing"->>'buying' = "foreignPricing"->'buying'->>'amount'
  AND "ticketPricing"->>'selling' = "foreignPricing"->'selling'->>'amount') IS TRUE
);
COMMIT;
