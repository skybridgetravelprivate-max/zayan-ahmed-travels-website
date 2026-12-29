BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
CREATE TABLE "CustomFieldRecord" (
 "resource" TEXT NOT NULL, "recordId" TEXT NOT NULL, "version" INTEGER NOT NULL DEFAULT 1,
 "definitionVersion" INTEGER NOT NULL, "values" JSONB NOT NULL DEFAULT '{}', "updatedById" TEXT NOT NULL,
 "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "CustomFieldRecord_pkey" PRIMARY KEY ("resource","recordId"),
 CONSTRAINT "CustomFieldRecord_resource_check" CHECK ("resource" IN ('leads','customers')),
 CONSTRAINT "CustomFieldRecord_values_check" CHECK (jsonb_typeof("values")='object'),
 CONSTRAINT "CustomFieldRecord_version_check" CHECK ("version">0 AND "definitionVersion">0)
);
ALTER TABLE "CustomFieldRecord" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "CustomFieldRecord" FROM PUBLIC;
DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON TABLE public."CustomFieldRecord" FROM %I',r); END IF; END LOOP; END $$;
COMMIT;
