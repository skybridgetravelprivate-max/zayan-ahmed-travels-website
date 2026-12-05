-- Preserve existing invoices as GENERAL; no data deletion or financial reposting.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
ALTER TABLE "ServiceInvoice" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'GENERAL';
ALTER TABLE "ServiceInvoice" ADD CONSTRAINT "ServiceInvoice_kind_check" CHECK ("kind" IN ('GENERAL', 'VISA'));
ALTER TABLE "ServiceInvoiceLine" ADD COLUMN "visaDetails" JSONB;
COMMIT;
