BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- Existing groups and reservations keep unknown itineraries as SQL NULL.
ALTER TABLE "TicketGroup" ADD COLUMN     "flightItinerary" JSONB,
ADD COLUMN     "itineraryRevision" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "TicketSeatBooking" ADD COLUMN     "flightItinerary" JSONB;

ALTER TABLE "TicketGroup" ADD CONSTRAINT "TicketGroup_itinerary_revision_check" CHECK ("itineraryRevision" >= 0);
ALTER TABLE "TicketGroup" ADD CONSTRAINT "TicketGroup_itinerary_shape" CHECK (
  "flightItinerary" IS NULL OR (
    jsonb_typeof("flightItinerary") = 'object' AND "flightItinerary" ->> 'version' = '1'
    AND jsonb_typeof("flightItinerary" -> 'flights') = 'array'
    AND jsonb_array_length("flightItinerary" -> 'flights') BETWEEN 1 AND 20
  ) IS TRUE
);
ALTER TABLE "TicketSeatBooking" ADD CONSTRAINT "TicketSeatBooking_itinerary_shape" CHECK (
  "flightItinerary" IS NULL OR (
    jsonb_typeof("flightItinerary") = 'object' AND "flightItinerary" ->> 'version' = '1'
    AND jsonb_typeof("flightItinerary" -> 'flights') = 'array'
    AND jsonb_array_length("flightItinerary" -> 'flights') BETWEEN 1 AND 20
  ) IS TRUE
);
ALTER TABLE "TicketGroup" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TicketSeatBooking" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "TicketGroup", "TicketSeatBooking" FROM PUBLIC;
DO $$ DECLARE role_name TEXT; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON TABLE "TicketGroup", "TicketSeatBooking" FROM %I',role_name);
  END IF;
 END LOOP;
END $$;
COMMIT;
