BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- Existing financial snapshots and private table permissions are unchanged.
ALTER TABLE "ServiceInvoiceLine" ADD COLUMN     "passengerId" TEXT,
ADD COLUMN     "visaApplicationId" TEXT;

-- CreateIndex
CREATE INDEX "ServiceInvoiceLine_passengerId_idx" ON "ServiceInvoiceLine"("passengerId");

-- CreateIndex
CREATE INDEX "ServiceInvoiceLine_visaApplicationId_idx" ON "ServiceInvoiceLine"("visaApplicationId");

-- AddForeignKey
ALTER TABLE "ServiceInvoiceLine" ADD CONSTRAINT "ServiceInvoiceLine_passengerId_fkey" FOREIGN KEY ("passengerId") REFERENCES "Passenger"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceInvoiceLine" ADD CONSTRAINT "ServiceInvoiceLine_visaApplicationId_fkey" FOREIGN KEY ("visaApplicationId") REFERENCES "VisaApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ServiceInvoiceLine" ADD CONSTRAINT "ServiceInvoiceLine_application_requires_passenger" CHECK ("visaApplicationId" IS NULL OR "passengerId" IS NOT NULL);
COMMIT;
