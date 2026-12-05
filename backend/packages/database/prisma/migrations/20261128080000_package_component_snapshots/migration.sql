-- Nullable snapshots preserve existing bookings; no financial reposting or data deletion.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
ALTER TABLE "UmrahBooking" ADD COLUMN "packageComponents" JSONB;
ALTER TABLE "UmrahBooking" ADD COLUMN "packageSubmissionHash" TEXT;
COMMIT;
