BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE TABLE "InvoiceContext" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "kind" TEXT NOT NULL CHECK ("kind" IN ('TICKET','HOTEL','TRANSPORT','PACKAGE','GENERAL','VISA')),
 "sourceId" TEXT NOT NULL,
 "branchId" TEXT NOT NULL REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "createdById" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "manualVoucherNo" TEXT,
 "consultantId" TEXT REFERENCES "Consultant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "consultantName" TEXT,
 "shirkaId" TEXT REFERENCES "Shirka"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "shirkaName" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "InvoiceContext_kind_sourceId_key" ON "InvoiceContext"("kind","sourceId");
CREATE INDEX "InvoiceContext_consultantId_createdAt_idx" ON "InvoiceContext"("consultantId","createdAt");
CREATE INDEX "InvoiceContext_shirkaId_idx" ON "InvoiceContext"("shirkaId");
ALTER TABLE "InvoiceContext" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "InvoiceContext" FROM PUBLIC;
DO $$ DECLARE role_name TEXT; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON TABLE "InvoiceContext" FROM %I',role_name);
  END IF;
 END LOOP;
END $$;
COMMIT;
