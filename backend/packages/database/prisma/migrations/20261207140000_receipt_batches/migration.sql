BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE TABLE "ReceiptBatch" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "batchNumber" TEXT NOT NULL,
  "fingerprint" VARCHAR(64) NOT NULL,
  "customerId" TEXT NOT NULL REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "branchId" TEXT NOT NULL REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdById" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "amount" DECIMAL(18,2) NOT NULL CHECK ("amount" > 0),
  "method" TEXT NOT NULL CHECK ("method" IN ('CASH','BANK')),
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "ReceiptBatch_batchNumber_key" ON "ReceiptBatch"("batchNumber");
CREATE INDEX "ReceiptBatch_customerId_createdAt_idx" ON "ReceiptBatch"("customerId","createdAt");
CREATE INDEX "ReceiptBatch_branchId_createdAt_idx" ON "ReceiptBatch"("branchId","createdAt");
ALTER TABLE "Receipt" ADD COLUMN "batchId" TEXT REFERENCES "ReceiptBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Receipt_batchId_idx" ON "Receipt"("batchId");
ALTER TABLE "ReceiptBatch" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "ReceiptBatch" FROM PUBLIC;
DO $$ DECLARE role_name TEXT; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON TABLE "ReceiptBatch" FROM %I',role_name);
  END IF;
 END LOOP;
END $$;
COMMIT;
