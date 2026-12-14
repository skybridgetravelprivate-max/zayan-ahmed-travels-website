BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- CreateTable
CREATE TABLE "TransportCancellationRecord" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,
    "originalFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TransportCancellationRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransportCancellationLine" (
    "id" TEXT NOT NULL,
    "cancellationId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "supplierId" TEXT,
    "originalSelling" DECIMAL(18,2) NOT NULL,
    "originalCost" DECIMAL(18,2) NOT NULL,
    "originalPaid" DECIMAL(18,2) NOT NULL,
    "customerFee" DECIMAL(18,2) NOT NULL,
    "supplierFee" DECIMAL(18,2) NOT NULL,
    "refundAmount" DECIMAL(18,2) NOT NULL,
    "receiptIds" TEXT[],

    CONSTRAINT "TransportCancellationLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransportCancellationJournalLink" (
    "id" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "journalId" TEXT NOT NULL,
    "originalJournalId" TEXT,

    CONSTRAINT "TransportCancellationJournalLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TransportCancellationRecord_invoiceId_key" ON "TransportCancellationRecord"("invoiceId");

-- CreateIndex
CREATE INDEX "TransportCancellationRecord_branchId_date_idx" ON "TransportCancellationRecord"("branchId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "TransportCancellationLine_bookingId_key" ON "TransportCancellationLine"("bookingId");

-- CreateIndex
CREATE INDEX "TransportCancellationLine_cancellationId_idx" ON "TransportCancellationLine"("cancellationId");

-- CreateIndex
CREATE UNIQUE INDEX "TransportCancellationJournalLink_journalId_key" ON "TransportCancellationJournalLink"("journalId");

-- CreateIndex
CREATE INDEX "TransportCancellationJournalLink_originalJournalId_idx" ON "TransportCancellationJournalLink"("originalJournalId");

-- CreateIndex
CREATE UNIQUE INDEX "TransportCancellationJournalLink_lineId_role_key" ON "TransportCancellationJournalLink"("lineId", "role");

-- AddForeignKey
ALTER TABLE "TransportCancellationRecord" ADD CONSTRAINT "TransportCancellationRecord_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "TransportInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportCancellationRecord" ADD CONSTRAINT "TransportCancellationRecord_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportCancellationRecord" ADD CONSTRAINT "TransportCancellationRecord_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportCancellationLine" ADD CONSTRAINT "TransportCancellationLine_cancellationId_fkey" FOREIGN KEY ("cancellationId") REFERENCES "TransportCancellationRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportCancellationLine" ADD CONSTRAINT "TransportCancellationLine_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "TransportBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportCancellationLine" ADD CONSTRAINT "TransportCancellationLine_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportCancellationLine" ADD CONSTRAINT "TransportCancellationLine_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportCancellationJournalLink" ADD CONSTRAINT "TransportCancellationJournalLink_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "TransportCancellationLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportCancellationJournalLink" ADD CONSTRAINT "TransportCancellationJournalLink_journalId_fkey" FOREIGN KEY ("journalId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportCancellationJournalLink" ADD CONSTRAINT "TransportCancellationJournalLink_originalJournalId_fkey" FOREIGN KEY ("originalJournalId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TransportCancellationRecord" ADD CONSTRAINT "TransportCancellationRecord_method_reason" CHECK ("method" IN ('CASH','BANK') AND length(btrim("reason")) BETWEEN 1 AND 1000);
ALTER TABLE "TransportCancellationLine" ALTER COLUMN "receiptIds" SET NOT NULL;
ALTER TABLE "TransportCancellationLine" ADD CONSTRAINT "TransportCancellationLine_amounts" CHECK (
 "originalSelling" >= 0 AND "originalCost" >= 0 AND "originalPaid" BETWEEN 0 AND "originalSelling"
 AND "customerFee" BETWEEN 0 AND "originalPaid" AND "supplierFee" BETWEEN 0 AND "originalCost"
 AND "refundAmount" = "originalPaid" - "customerFee" AND cardinality("receiptIds") <= 100
);
ALTER TABLE "TransportCancellationJournalLink" ADD CONSTRAINT "TransportCancellationJournalLink_role" CHECK (
 ("role" IN ('SALE_OFFSET','COST_OFFSET') AND "originalJournalId" IS NOT NULL AND "originalJournalId" <> "journalId")
 OR ("role" IN ('CUSTOMER_FEE','SUPPLIER_FEE','REFUND') AND "originalJournalId" IS NULL)
);
ALTER TABLE "TransportCancellationRecord" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TransportCancellationLine" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TransportCancellationJournalLink" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "TransportCancellationRecord", "TransportCancellationLine", "TransportCancellationJournalLink" FROM PUBLIC;
DO $$ DECLARE role_name TEXT; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON TABLE "TransportCancellationRecord", "TransportCancellationLine", "TransportCancellationJournalLink" FROM %I',role_name);
  END IF;
 END LOOP;
END $$;
COMMIT;
