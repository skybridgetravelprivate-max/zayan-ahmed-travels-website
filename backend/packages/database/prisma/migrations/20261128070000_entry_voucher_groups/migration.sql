-- Durable voucher grouping only; no legacy backfill, financial reposting or deletion.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE TABLE "EntryVoucher" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "voucherNumber" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "date" TIMESTAMP(3) NOT NULL,
  "branchId" TEXT NOT NULL,
  "createdById" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EntryVoucher_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "EntryVoucher_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EntryVoucher_voucherNumber_key" ON "EntryVoucher"("voucherNumber");
CREATE INDEX "EntryVoucher_branchId_date_idx" ON "EntryVoucher"("branchId", "date");
CREATE INDEX "EntryVoucher_createdById_idx" ON "EntryVoucher"("createdById");
ALTER TABLE "TicketSale" ADD COLUMN "entryVoucherId" TEXT;
CREATE INDEX "TicketSale_entryVoucherId_idx" ON "TicketSale"("entryVoucherId");
ALTER TABLE "TicketSale" ADD CONSTRAINT "TicketSale_entryVoucherId_fkey" FOREIGN KEY ("entryVoucherId") REFERENCES "EntryVoucher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EntryVoucher" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "EntryVoucher" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON TABLE "EntryVoucher" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON TABLE "EntryVoucher" FROM authenticated; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN REVOKE ALL ON TABLE "EntryVoucher" FROM service_role; END IF;
END $$;
COMMIT;
