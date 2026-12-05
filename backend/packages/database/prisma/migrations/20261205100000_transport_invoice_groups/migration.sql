BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- AlterTable
ALTER TABLE "TransportBooking" ADD COLUMN     "invoiceId" TEXT,
ADD COLUMN     "supplierId" TEXT;

-- CreateTable
CREATE TABLE "TransportInvoice" (
    "id" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "notes" TEXT,
    "fingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TransportInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TransportInvoice_invoiceNumber_key" ON "TransportInvoice"("invoiceNumber");

-- CreateIndex
CREATE INDEX "TransportInvoice_branchId_date_idx" ON "TransportInvoice"("branchId", "date");

-- CreateIndex
CREATE INDEX "TransportBooking_invoiceId_idx" ON "TransportBooking"("invoiceId");

-- CreateIndex
CREATE INDEX "TransportBooking_supplierId_idx" ON "TransportBooking"("supplierId");

-- AddForeignKey
ALTER TABLE "TransportBooking" ADD CONSTRAINT "TransportBooking_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "TransportInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportBooking" ADD CONSTRAINT "TransportBooking_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportInvoice" ADD CONSTRAINT "TransportInvoice_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportInvoice" ADD CONSTRAINT "TransportInvoice_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "TransportInvoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TransportBooking" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TransportVoucher" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "TransportInvoice", "TransportBooking", "TransportVoucher" FROM PUBLIC;
DO $$ DECLARE role_name TEXT; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON TABLE "TransportInvoice", "TransportBooking", "TransportVoucher" FROM %I',role_name);
  END IF;
 END LOOP;
END $$;
COMMIT;
