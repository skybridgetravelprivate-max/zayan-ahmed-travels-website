-- Preserve existing invoices as GENERAL; no data deletion or financial reposting.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
ALTER TABLE "ServiceInvoice" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'GENERAL';
ALTER TABLE "ServiceInvoice" ADD CONSTRAINT "ServiceInvoice_kind_check" CHECK ("kind" IN ('GENERAL', 'VISA'));
ALTER TABLE "ServiceInvoiceLine" ADD COLUMN "visaDetails" JSONB;
-- Financial invoices are served through the existing authenticated CRM API.
-- Keep passenger snapshots out of the Supabase Data API, including older grants.
ALTER TABLE "ServiceInvoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ServiceInvoiceLine" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "ServiceInvoice", "ServiceInvoiceLine" FROM PUBLIC;
DO $$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE "ServiceInvoice", "ServiceInvoiceLine" FROM %I', role_name);
    END IF;
  END LOOP;
END $$;
COMMIT;
