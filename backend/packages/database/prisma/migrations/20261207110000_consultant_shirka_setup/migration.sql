BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE TABLE "Consultant" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "code" TEXT NOT NULL UNIQUE,
 "name" TEXT NOT NULL,
 "phone" TEXT,
 "email" TEXT,
 "status" TEXT NOT NULL DEFAULT 'ACTIVE',
 "deletedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "Shirka" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "code" TEXT NOT NULL UNIQUE,
 "name" TEXT NOT NULL,
 "phone" TEXT,
 "email" TEXT,
 "status" TEXT NOT NULL DEFAULT 'ACTIVE',
 "deletedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL
);
ALTER TABLE "Consultant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Shirka" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "Consultant", "Shirka" FROM PUBLIC;
DO $$ DECLARE role_name TEXT; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON TABLE "Consultant", "Shirka" FROM %I',role_name);
  END IF;
 END LOOP;
END $$;
COMMIT;
