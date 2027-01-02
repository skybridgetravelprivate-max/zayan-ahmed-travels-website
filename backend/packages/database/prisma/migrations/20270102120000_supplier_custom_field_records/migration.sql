-- Extend the existing private metadata namespace; existing values and table privileges are unchanged.
BEGIN;
ALTER TABLE "CustomFieldRecord" DROP CONSTRAINT "CustomFieldRecord_resource_check";
ALTER TABLE "CustomFieldRecord" ADD CONSTRAINT "CustomFieldRecord_resource_check" CHECK ("resource" IN ('leads','customers','suppliers'));
COMMIT;
