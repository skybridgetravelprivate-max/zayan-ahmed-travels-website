BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE TABLE "TicketSeatBooking" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "bookingNumber" TEXT NOT NULL UNIQUE,
 "groupId" TEXT NOT NULL REFERENCES "TicketGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "customerId" TEXT NOT NULL REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "branchId" TEXT NOT NULL REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "createdById" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "seats" INTEGER NOT NULL CHECK ("seats">0),
 "status" TEXT NOT NULL DEFAULT 'HELD' CHECK ("status" IN ('HELD','BOOKED','RELEASED')),
 "notes" TEXT NOT NULL DEFAULT '',
 "fingerprint" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "TicketSeatBooking_groupId_status_idx" ON "TicketSeatBooking"("groupId","status");
CREATE INDEX "TicketSeatBooking_branchId_createdAt_idx" ON "TicketSeatBooking"("branchId","createdAt");
CREATE INDEX "TicketSeatBooking_customerId_idx" ON "TicketSeatBooking"("customerId");
-- Historical counters are not rewritten. The guard applies to every new/updated inventory row.
ALTER TABLE "TicketGroup" ADD CONSTRAINT "TicketGroup_valid_capacity" CHECK ("totalSeats">=0 AND "reservedSeats">=0 AND "reservedSeats"<="totalSeats") NOT VALID;
ALTER TABLE "TicketSeatBooking" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TicketGroup" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "TicketSeatBooking", "TicketGroup" FROM PUBLIC;
DO $$ DECLARE role_name TEXT; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON TABLE "TicketSeatBooking", "TicketGroup" FROM %I',role_name);
  END IF;
 END LOOP;
END $$;
COMMIT;
