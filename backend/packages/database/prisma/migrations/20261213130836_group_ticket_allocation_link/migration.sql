BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- Existing tickets retain SQL NULL; no inventory or ledger values are changed.
ALTER TABLE "TicketSale" ADD COLUMN     "seatBookingId" TEXT;

-- CreateIndex
CREATE INDEX "TicketSale_seatBookingId_idx" ON "TicketSale"("seatBookingId");

-- AddForeignKey
ALTER TABLE "TicketSale" ADD CONSTRAINT "TicketSale_seatBookingId_fkey" FOREIGN KEY ("seatBookingId") REFERENCES "TicketSeatBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TicketSale" ADD CONSTRAINT "TicketSale_allocation_required_links" CHECK (
  "seatBookingId" IS NULL OR ("groupId" IS NOT NULL AND "customerId" IS NOT NULL AND "branchId" IS NOT NULL AND "passengerId" IS NOT NULL)
);
COMMIT;
