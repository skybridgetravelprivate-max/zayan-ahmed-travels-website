BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
ALTER TABLE "HotelStaySegment"
 ADD COLUMN "mealPlan" TEXT,
 ADD COLUMN "roomView" TEXT,
 ADD COLUMN "adultsPerRoom" INTEGER,
 ADD COLUMN "childrenPerRoom" INTEGER,
 ADD COLUMN "cancellationDeadline" TIMESTAMP(3),
 ADD CONSTRAINT "HotelStaySegment_guest_composition_check" CHECK (
  ("adultsPerRoom" IS NULL AND "childrenPerRoom" IS NULL) OR
  ("adultsPerRoom" IS NOT NULL AND "childrenPerRoom" IS NOT NULL AND "adultsPerRoom">=0 AND "childrenPerRoom">=0 AND "adultsPerRoom"+"childrenPerRoom" BETWEEN 1 AND 20)
 );
ALTER TABLE "HotelStaySegment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HotelStayRoom" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HotelStayRoomPax" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "HotelStaySegment", "HotelStayRoom", "HotelStayRoomPax" FROM PUBLIC;
DO $$ DECLARE role_name TEXT; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON TABLE "HotelStaySegment", "HotelStayRoom", "HotelStayRoomPax" FROM %I',role_name);
  END IF;
 END LOOP;
END $$;
COMMIT;
