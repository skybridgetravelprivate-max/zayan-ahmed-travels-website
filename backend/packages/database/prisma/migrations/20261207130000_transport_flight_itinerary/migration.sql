BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
ALTER TABLE "TransportBooking" ADD COLUMN "flightItinerary" JSONB;
ALTER TABLE "TransportBooking" ADD CONSTRAINT "TransportBooking_flightItinerary_shape" CHECK (
  "flightItinerary" IS NULL OR (
    jsonb_typeof("flightItinerary") = 'object'
    AND "flightItinerary" ->> 'version' = '1'
    AND jsonb_typeof("flightItinerary" -> 'flights') = 'array'
    AND jsonb_array_length("flightItinerary" -> 'flights') BETWEEN 1 AND 20
  ) IS TRUE
);
ALTER TABLE "TransportBooking" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "TransportBooking" FROM PUBLIC;
DO $$ DECLARE role_name TEXT; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON TABLE "TransportBooking" FROM %I',role_name);
  END IF;
 END LOOP;
END $$;
COMMIT;
