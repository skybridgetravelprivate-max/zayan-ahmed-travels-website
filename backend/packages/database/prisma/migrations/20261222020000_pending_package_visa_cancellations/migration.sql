-- Financial reversal closes only unsubmitted package visas. No provider
-- withdrawal, external refund or historical status rewrite is inferred.
BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='60s';
CREATE TABLE "PackageVisaCancellation" (
 "bookingId" text PRIMARY KEY REFERENCES "UmrahBooking"(id) ON DELETE RESTRICT,
 "foreignRefundId" text UNIQUE REFERENCES "InvoiceForeignRefund"(id) ON DELETE RESTRICT,
 "reviewedCancellationId" text UNIQUE REFERENCES "ReviewedInvoiceCancellation"(id) ON DELETE RESTRICT,
 "priorVisas" jsonb NOT NULL,
 "createdAt" timestamptz NOT NULL DEFAULT now(),
 CHECK (("foreignRefundId" IS NOT NULL)::integer+("reviewedCancellationId" IS NOT NULL)::integer=1),
 CHECK (jsonb_typeof("priorVisas")='array' AND jsonb_array_length("priorVisas") BETWEEN 1 AND 100)
);
ALTER TABLE "PackageVisaCancellation" ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION pending_package_visa_evidence(v_booking_id text, v_closed boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_parent "UmrahBooking"%ROWTYPE; v_component record; v_visa "UmrahVisa"%ROWTYPE;
 v_expected_id text; v_expected_count integer:=0; v_actual_count integer; v_result jsonb:='[]'::jsonb;
BEGIN
 SELECT * INTO STRICT v_parent FROM "UmrahBooking" WHERE id=v_booking_id FOR UPDATE;
 PERFORM id FROM "UmrahVisa" WHERE "bookingId"=v_booking_id ORDER BY id FOR UPDATE;
 SELECT count(*) INTO v_actual_count FROM "UmrahVisa" WHERE "bookingId"=v_booking_id;
 IF v_parent."packageSubmissionHash" IS NULL OR jsonb_typeof(v_parent."packageComponents"->'components') IS DISTINCT FROM 'array' THEN
  IF v_actual_count<>0 THEN RAISE EXCEPTION 'Package visa reversal requires the original posted component snapshot'; END IF;
  RETURN v_result;
 END IF;
 FOR v_component IN SELECT value,ordinality FROM jsonb_array_elements(v_parent."packageComponents"->'components') WITH ORDINALITY LOOP
  IF v_component.value->>'passengerId' IS NULL THEN CONTINUE; END IF;
  v_expected_count:=v_expected_count+1;
  IF v_component.value->>'kind'<>'VISA' OR v_component.value->>'qty'<>'1' OR v_expected_count>100 THEN RAISE EXCEPTION 'Package visa component identity requires review'; END IF;
  v_expected_id:='pv_'||encode(sha256(convert_to('['||to_json(v_booking_id)::text||','||(v_component.ordinality-1)::text||']','UTF8')),'hex');
  SELECT * INTO v_visa FROM "UmrahVisa" WHERE id=v_expected_id AND "bookingId"=v_booking_id;
  IF NOT FOUND OR v_visa."passengerId" IS DISTINCT FROM v_component.value->>'passengerId'
   OR v_visa."supplierId" IS DISTINCT FROM v_component.value->>'supplierId'
   OR v_visa.cost IS DISTINCT FROM (v_component.value->>'cost')::numeric
   OR v_visa."sellingPrice" IS DISTINCT FROM (v_component.value->>'net')::numeric
   OR NOT EXISTS(SELECT 1 FROM "Passenger" WHERE id=v_visa."passengerId" AND "customerId"=v_parent."customerId") THEN
   RAISE EXCEPTION 'Package visa commercial identity requires review';
  END IF;
  IF (v_closed AND v_visa.status<>'CANCELLED') OR v_visa.status NOT IN ('DOCUMENT_PENDING','READY','CANCELLED')
   OR nullif(btrim(v_visa."applicationNumber"),'') IS NOT NULL OR v_visa."submittedAt" IS NOT NULL
   OR nullif(btrim(v_visa."visaNumber"),'') IS NOT NULL OR v_visa."approvedAt" IS NOT NULL OR v_visa."expiresAt" IS NOT NULL THEN
   RAISE EXCEPTION 'Package visa has processing history; reviewed provider reversal is required';
  END IF;
  v_result:=v_result||jsonb_build_array(jsonb_build_object('id',v_visa.id,'status',v_visa.status,'passengerId',v_visa."passengerId",'supplierId',v_visa."supplierId",'cost',v_visa.cost::text,'sellingPrice',v_visa."sellingPrice"::text));
 END LOOP;
 IF v_actual_count<>v_expected_count THEN RAISE EXCEPTION 'Package visa record count requires review'; END IF;
 RETURN v_result;
END $$;

CREATE FUNCTION protect_posted_package_visa() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_parent "UmrahBooking"%ROWTYPE; v_id text; v_old jsonb; v_new jsonb; v_field text;
BEGIN
 IF TG_OP<>'INSERT' THEN v_old:=to_jsonb(OLD); END IF;
 IF TG_OP<>'DELETE' THEN v_new:=to_jsonb(NEW); END IF;
 FOR v_id IN SELECT DISTINCT x FROM unnest(ARRAY[v_old->>'bookingId',v_new->>'bookingId']) x WHERE x IS NOT NULL ORDER BY x LOOP
  SELECT * INTO v_parent FROM "UmrahBooking" WHERE id=v_id FOR UPDATE;
  IF NOT FOUND THEN CONTINUE; END IF;
  -- A cancelled parent may never acquire new processing records, including
  -- legacy parents; notes on an existing record remain editable.
  IF v_parent.status='CANCELLED' OR EXISTS(SELECT 1 FROM "PackageVisaCancellation" WHERE "bookingId"=v_id) THEN
   IF TG_OP<>'UPDATE' OR (v_old-'notes'-'updatedAt') IS DISTINCT FROM (v_new-'notes'-'updatedAt') THEN RAISE EXCEPTION 'Closed package visa history is immutable'; END IF;
  ELSIF v_parent."packageSubmissionHash" IS NOT NULL THEN
   IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Posted package visa history cannot be deleted'; END IF;
   IF TG_OP='UPDATE' THEN
    FOREACH v_field IN ARRAY ARRAY['id','bookingId','passengerId','supplierId','cost','sellingPrice','createdAt'] LOOP
     IF v_old->v_field IS DISTINCT FROM v_new->v_field THEN RAISE EXCEPTION 'Posted package visa commercial identity is immutable'; END IF;
    END LOOP;
    IF v_old->>'status' IN ('SUBMITTED','PROCESSING','APPROVED','REJECTED','EXPIRED')
     OR nullif(btrim(v_old->>'applicationNumber'),'') IS NOT NULL OR v_old->>'submittedAt' IS NOT NULL
     OR nullif(btrim(v_old->>'visaNumber'),'') IS NOT NULL OR v_old->>'approvedAt' IS NOT NULL OR v_old->>'expiresAt' IS NOT NULL THEN
     IF v_new->>'status' NOT IN ('SUBMITTED','PROCESSING','APPROVED','REJECTED','EXPIRED') AND v_new->>'status' IS DISTINCT FROM v_old->>'status' THEN RAISE EXCEPTION 'Package visa processing history cannot be reset'; END IF;
     FOREACH v_field IN ARRAY ARRAY['applicationNumber','submittedAt','visaNumber','approvedAt','expiresAt'] LOOP
      IF nullif(btrim(v_old->>v_field),'') IS NOT NULL AND v_old->v_field IS DISTINCT FROM v_new->v_field THEN RAISE EXCEPTION 'Package visa processing history cannot be erased or replaced'; END IF;
     END LOOP;
    END IF;
   END IF;
  END IF;
 END LOOP;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER protect_posted_package_visa BEFORE INSERT OR UPDATE OR DELETE ON "UmrahVisa"
FOR EACH ROW EXECUTE FUNCTION protect_posted_package_visa();

CREATE FUNCTION close_pending_package_visas() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_prior jsonb; v_refund text; v_cancellation text;
BEGIN
 IF EXISTS(SELECT 1 FROM "PackageVisaCancellation" WHERE "bookingId"=OLD.id) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Closed package visa parent is immutable'; END IF;
  IF (to_jsonb(OLD)-'notes'-'updatedAt') IS DISTINCT FROM (to_jsonb(NEW)-'notes'-'updatedAt') THEN RAISE EXCEPTION 'Closed package visa parent is immutable'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF NEW.status<>'CANCELLED' OR OLD.status='CANCELLED' THEN RETURN NEW; END IF;
 v_prior:=pending_package_visa_evidence(OLD.id,false);
 IF jsonb_array_length(v_prior)=0 THEN RETURN NEW; END IF;
 SELECT id INTO v_refund FROM "InvoiceForeignRefund" WHERE "bookingId"=OLD.id AND "sourceKind"='package';
 SELECT id INTO v_cancellation FROM "ReviewedInvoiceCancellation" WHERE data->>'kind'='package' AND data->>'sourceId'=OLD.id;
 IF (v_refund IS NOT NULL)::integer+(v_cancellation IS NOT NULL)::integer<>1 THEN RAISE EXCEPTION 'Package visa closure requires a reviewed financial cancellation'; END IF;
 UPDATE "UmrahVisa" SET status='CANCELLED',"updatedAt"=clock_timestamp() WHERE "bookingId"=OLD.id AND status<>'CANCELLED';
 INSERT INTO "PackageVisaCancellation" ("bookingId","foreignRefundId","reviewedCancellationId","priorVisas") VALUES (OLD.id,v_refund,v_cancellation,v_prior);
 RETURN NEW;
END $$;
CREATE TRIGGER close_pending_package_visas BEFORE UPDATE OR DELETE ON "UmrahBooking"
FOR EACH ROW EXECUTE FUNCTION close_pending_package_visas();

CREATE FUNCTION immutable_package_visa_cancellation() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP<>'INSERT' OR pg_trigger_depth()<2 THEN RAISE EXCEPTION 'Package visa cancellation evidence is generated by the parent transition and immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER immutable_package_visa_cancellation BEFORE INSERT OR UPDATE OR DELETE ON "PackageVisaCancellation"
FOR EACH ROW EXECUTE FUNCTION immutable_package_visa_cancellation();

CREATE FUNCTION verify_package_visa_cancellation() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_parent "UmrahBooking"%ROWTYPE; v_current jsonb; v_prior jsonb;
BEGIN
 SELECT * INTO STRICT v_parent FROM "UmrahBooking" WHERE id=NEW."bookingId";
 IF v_parent.status<>'CANCELLED' THEN RAISE EXCEPTION 'Package visa cancellation parent must be closed'; END IF;
 v_current:=pending_package_visa_evidence(NEW."bookingId",true);
 SELECT jsonb_agg(value||jsonb_build_object('status','CANCELLED') ORDER BY ordinality) INTO v_prior FROM jsonb_array_elements(NEW."priorVisas") WITH ORDINALITY;
 IF v_current IS DISTINCT FROM v_prior THEN RAISE EXCEPTION 'Package visa cancellation evidence does not reconcile'; END IF;
 IF NEW."foreignRefundId" IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM "InvoiceForeignRefund" WHERE id=NEW."foreignRefundId" AND "bookingId"=NEW."bookingId" AND "sourceKind"='package') THEN RAISE EXCEPTION 'Package visa refund identity mismatch'; END IF;
  PERFORM validate_invoice_foreign_refund(NEW."foreignRefundId");
 ELSE
  IF NOT EXISTS(SELECT 1 FROM "ReviewedInvoiceCancellation" WHERE id=NEW."reviewedCancellationId" AND data->>'kind'='package' AND data->>'sourceId'=NEW."bookingId") THEN RAISE EXCEPTION 'Package visa cancellation identity mismatch'; END IF;
  PERFORM validate_reviewed_cancellation(NEW."reviewedCancellationId",true);
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER verify_package_visa_cancellation AFTER INSERT ON "PackageVisaCancellation"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_package_visa_cancellation();

DO $$ DECLARE v_role text; v_function text; BEGIN
 FOREACH v_role IN ARRAY ARRAY['PUBLIC','anon','authenticated','service_role'] LOOP
  IF v_role='PUBLIC' OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname=v_role) THEN
   EXECUTE format('REVOKE ALL ON "PackageVisaCancellation" FROM %s',CASE v_role WHEN 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(v_role) END);
   FOREACH v_function IN ARRAY ARRAY['pending_package_visa_evidence(text,boolean)','protect_posted_package_visa()','close_pending_package_visas()','immutable_package_visa_cancellation()','verify_package_visa_cancellation()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM %s',v_function,CASE v_role WHEN 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(v_role) END);
   END LOOP;
  END IF;
 END LOOP;
END $$;
COMMIT;
