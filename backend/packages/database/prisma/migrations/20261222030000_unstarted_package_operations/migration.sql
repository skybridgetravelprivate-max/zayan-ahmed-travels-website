BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='60s';

CREATE TABLE "PackageOperationalCancellation" (
 "bookingId" text PRIMARY KEY REFERENCES "UmrahBooking"(id) ON DELETE RESTRICT,
 "foreignRefundId" text UNIQUE REFERENCES "InvoiceForeignRefund"(id) ON DELETE RESTRICT,
 "reviewedCancellationId" text UNIQUE REFERENCES "ReviewedInvoiceCancellation"(id) ON DELETE RESTRICT,
 "priorOperations" jsonb NOT NULL,
 "createdAt" timestamptz NOT NULL DEFAULT now(),
 CHECK (("foreignRefundId" IS NOT NULL)::integer+("reviewedCancellationId" IS NOT NULL)::integer=1),
 CHECK (jsonb_typeof("priorOperations")='array' AND jsonb_array_length("priorOperations") BETWEEN 1 AND 100)
);
ALTER TABLE "PackageOperationalCancellation" ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION pending_package_operation_evidence(v_booking_id text,v_closed boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_parent "UmrahBooking"%ROWTYPE; v_link "PackageComponentLink"%ROWTYPE; v_component jsonb; v_source jsonb;
 v_table text; v_column text; v_id text; v_field text; v_count integer:=0; v_result jsonb:='[]'::jsonb;
BEGIN
 SELECT * INTO STRICT v_parent FROM "UmrahBooking" WHERE id=v_booking_id FOR UPDATE;
 FOR v_link IN SELECT * FROM "PackageComponentLink" WHERE "bookingId"=v_booking_id ORDER BY "componentIndex" FOR UPDATE LOOP
  v_count:=v_count+1;
  v_component:=v_parent."packageComponents"->'components'->v_link."componentIndex";
  IF v_count>100 OR v_parent."packageSubmissionHash" IS NULL OR v_parent."groupId" IS NOT NULL OR v_component IS NULL OR v_component->>'kind' IS DISTINCT FROM v_link.kind THEN RAISE EXCEPTION 'Package operational component identity requires review'; END IF;
  v_table:=CASE v_link.kind WHEN 'TICKET' THEN 'TicketSale' WHEN 'HOTEL' THEN 'HotelBooking' WHEN 'TRANSPORT' THEN 'TransportBooking' END;
  v_column:=CASE v_link.kind WHEN 'TICKET' THEN 'ticketSaleId' WHEN 'HOTEL' THEN 'hotelBookingId' WHEN 'TRANSPORT' THEN 'transportBookingId' END;
  v_id:=coalesce(v_link."ticketSaleId",v_link."hotelBookingId",v_link."transportBookingId");
  IF v_table IS NULL THEN RAISE EXCEPTION 'Package operational type requires review'; END IF;
  EXECUTE format('SELECT to_jsonb(s) FROM %I s WHERE id=$1 FOR UPDATE',v_table) INTO v_source USING v_id;
  IF v_source IS NULL OR v_source->>'branchId' IS DISTINCT FROM v_parent."branchId" OR v_source->>'customerId' IS DISTINCT FROM v_parent."customerId"
   OR ((v_component->>'cost')::numeric>0 AND v_source->>'supplierId' IS DISTINCT FROM v_component->>'supplierId')
   OR coalesce(v_source->>'currency','PKR')<>'PKR' OR coalesce((v_source->>'exchangeRate')::numeric,1)<>1 OR coalesce(v_source->>'paymentStatus','UNPAID')<>'UNPAID'
   OR (v_source->'foreignPricing' IS NOT NULL AND v_source->'foreignPricing'<>'null'::jsonb)
   OR (v_source->'invoiceForeignPricing' IS NOT NULL AND v_source->'invoiceForeignPricing'<>'null'::jsonb) THEN RAISE EXCEPTION 'Package operational ownership or pricing requires review'; END IF;
  FOREACH v_field IN ARRAY ARRAY['fare','tax','commission','discount','net','cost','profit','paidAmount','sellingPrice','paid','balance'] LOOP
   IF coalesce((v_source->>v_field)::numeric,0)<>0 THEN RAISE EXCEPTION 'Package operational booking has independent prices'; END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM "Receipt" r WHERE to_jsonb(r)->>v_column=v_id) OR EXISTS(SELECT 1 FROM "JournalEntry" j WHERE j."sourceId"=v_id AND j.module IN(CASE v_link.kind WHEN 'TICKET' THEN 'ticket' WHEN 'HOTEL' THEN 'reservation' ELSE 'transport' END,CASE v_link.kind WHEN 'TICKET' THEN 'tickets' WHEN 'HOTEL' THEN 'hotel' ELSE 'transport' END)) THEN RAISE EXCEPTION 'Package operational booking has independent financial history'; END IF;
  IF v_closed AND v_source->>'status'<>'CANCELLED' THEN RAISE EXCEPTION 'Package operational booking must be closed'; END IF;
  IF v_link.kind='TICKET' THEN
   IF v_source->>'status' NOT IN ('BOOKED','CANCELLED') OR nullif(btrim(v_source->>'ticketNumber'),'') IS NOT NULL OR v_source->>'pnrId' IS NOT NULL OR v_source->>'groupId' IS NOT NULL OR v_source->>'seatBookingId' IS NOT NULL OR v_source->>'entryVoucherId' IS NOT NULL
    OR EXISTS(SELECT 1 FROM "TicketRefund" WHERE "ticketId"=v_id) OR EXISTS(SELECT 1 FROM "TicketReissue" WHERE "originalTicketId"=v_id OR "newTicketId"=v_id) THEN RAISE EXCEPTION 'Package operational ticket requires reviewed provider reversal'; END IF;
  ELSIF v_link.kind='HOTEL' THEN
   IF upper(v_source->>'status') NOT IN ('TENTATIVE','DRAFT','PENDING','RESERVED','CANCELLED') OR v_source->>'type'<>'TENTATIVE' OR v_source->>'parentBookingId' IS NOT NULL
    OR (NOT v_closed AND v_source->>'cancelledAt' IS NOT NULL) OR EXISTS(SELECT 1 FROM "HotelBooking" WHERE "parentBookingId"=v_id)
    OR EXISTS(SELECT 1 FROM "HotelStaySegment" WHERE "bookingId"=v_id) OR EXISTS(SELECT 1 FROM "HotelVoucher" WHERE "bookingId"=v_id) OR EXISTS(SELECT 1 FROM "TransportBooking" WHERE "hotelBookingId"=v_id) THEN RAISE EXCEPTION 'Package operational stay has confirmation, inventory or linked service history'; END IF;
  ELSE
   IF upper(v_source->>'status') NOT IN ('RESERVED','DRAFT','PENDING','CANCELLED') OR v_source->>'invoiceId' IS NOT NULL OR v_source->>'vehicleId' IS NOT NULL OR v_source->>'driverId' IS NOT NULL OR nullif(btrim(v_source->>'driverName'),'') IS NOT NULL OR nullif(btrim(v_source->>'driverContact'),'') IS NOT NULL OR v_source->>'hotelBookingId' IS NOT NULL
    OR (v_source->>'umrahBookingId' IS NOT NULL AND v_source->>'umrahBookingId'<>v_booking_id) OR EXISTS(SELECT 1 FROM "TransportVoucher" WHERE "bookingId"=v_id) THEN RAISE EXCEPTION 'Package operational transport requires reviewed provider reversal'; END IF;
  END IF;
  v_result:=v_result||jsonb_build_array(jsonb_build_object('linkId',v_link.id,'componentIndex',v_link."componentIndex",'kind',v_link.kind,'source',v_source-'updatedAt'-'notes'-'specialRequests'-'cancelReason'-'cancelledAt'));
 END LOOP;
 RETURN v_result;
END $$;

CREATE FUNCTION protect_package_operation_history() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_parent "UmrahBooking"%ROWTYPE; v_link "PackageComponentLink"%ROWTYPE; v_old jsonb:=to_jsonb(OLD); v_new jsonb; v_field text;
BEGIN
 SELECT * INTO v_link FROM "PackageComponentLink" WHERE (TG_TABLE_NAME='TicketSale' AND "ticketSaleId"=OLD.id) OR (TG_TABLE_NAME='HotelBooking' AND "hotelBookingId"=OLD.id) OR (TG_TABLE_NAME='TransportBooking' AND "transportBookingId"=OLD.id);
 IF NOT FOUND THEN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END IF;
 SELECT * INTO STRICT v_parent FROM "UmrahBooking" WHERE id=v_link."bookingId" FOR UPDATE;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Package operational history cannot be deleted'; END IF;
 v_new:=to_jsonb(NEW);
 IF v_parent.status='CANCELLED' OR EXISTS(SELECT 1 FROM "PackageOperationalCancellation" WHERE "bookingId"=v_parent.id) THEN
  IF (v_old-'notes'-'updatedAt') IS DISTINCT FROM (v_new-'notes'-'updatedAt') THEN RAISE EXCEPTION 'Closed package operational history is immutable'; END IF;
 ELSE
  -- Provider evidence cannot be erased to make an actual service look unstarted.
  FOREACH v_field IN ARRAY CASE TG_TABLE_NAME WHEN 'TicketSale' THEN ARRAY['ticketNumber','pnrId','groupId','seatBookingId','entryVoucherId'] WHEN 'HotelBooking' THEN ARRAY['parentBookingId'] ELSE ARRAY['invoiceId','vehicleId','driverId','driverName','driverContact','hotelBookingId'] END LOOP
   IF nullif(btrim(v_old->>v_field),'') IS NOT NULL AND v_old->v_field IS DISTINCT FROM v_new->v_field THEN RAISE EXCEPTION 'Package operational provider history cannot be erased or replaced'; END IF;
  END LOOP;
  IF TG_TABLE_NAME='HotelBooking' AND v_old->>'type'<>'TENTATIVE' AND v_old->'type' IS DISTINCT FROM v_new->'type' THEN RAISE EXCEPTION 'Package operational confirmation history cannot be reset'; END IF;
  IF (TG_TABLE_NAME='TicketSale' AND v_old->>'status' NOT IN ('BOOKED','CANCELLED') AND v_new->>'status' IN ('BOOKED','CANCELLED')) OR (TG_TABLE_NAME<>'TicketSale' AND upper(v_old->>'status') NOT IN ('TENTATIVE','DRAFT','PENDING','RESERVED','CANCELLED') AND upper(v_new->>'status') IN ('TENTATIVE','DRAFT','PENDING','RESERVED','CANCELLED')) THEN RAISE EXCEPTION 'Package operational service history cannot be reset'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_package_operation_history BEFORE UPDATE OR DELETE ON "TicketSale" FOR EACH ROW EXECUTE FUNCTION protect_package_operation_history();
CREATE TRIGGER protect_package_operation_history BEFORE UPDATE OR DELETE ON "HotelBooking" FOR EACH ROW EXECUTE FUNCTION protect_package_operation_history();
CREATE TRIGGER protect_package_operation_history BEFORE UPDATE OR DELETE ON "TransportBooking" FOR EACH ROW EXECUTE FUNCTION protect_package_operation_history();

CREATE FUNCTION close_unstarted_package_operations() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_prior jsonb; v_refund text; v_cancellation text; v_date timestamptz; v_row jsonb;
BEGIN
 IF EXISTS(SELECT 1 FROM "PackageOperationalCancellation" WHERE "bookingId"=OLD.id) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Closed package operational parent is immutable'; END IF;
  IF (to_jsonb(OLD)-'notes'-'updatedAt') IS DISTINCT FROM (to_jsonb(NEW)-'notes'-'updatedAt') THEN RAISE EXCEPTION 'Closed package operational parent is immutable'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF NEW.status<>'CANCELLED' OR OLD.status='CANCELLED' THEN RETURN NEW; END IF;
 v_prior:=pending_package_operation_evidence(OLD.id,false);
 IF jsonb_array_length(v_prior)=0 THEN RETURN NEW; END IF;
 SELECT id,date INTO v_refund,v_date FROM "InvoiceForeignRefund" WHERE "bookingId"=OLD.id AND "sourceKind"='package';
 SELECT id INTO v_cancellation FROM "ReviewedInvoiceCancellation" WHERE data->>'kind'='package' AND data->>'sourceId'=OLD.id;
 IF (v_refund IS NOT NULL)::integer+(v_cancellation IS NOT NULL)::integer<>1 THEN RAISE EXCEPTION 'Package operational closure requires reviewed financial cancellation'; END IF;
 IF v_cancellation IS NOT NULL THEN SELECT (data->>'date')::timestamptz INTO v_date FROM "ReviewedInvoiceCancellation" WHERE id=v_cancellation; END IF;
 FOR v_row IN SELECT value FROM jsonb_array_elements(v_prior) LOOP
  IF v_row->>'kind'='TICKET' THEN UPDATE "TicketSale" SET status='CANCELLED',"updatedAt"=clock_timestamp() WHERE id=v_row->'source'->>'id';
  ELSIF v_row->>'kind'='HOTEL' THEN UPDATE "HotelBooking" SET status='CANCELLED',"cancelledAt"=v_date,"cancelReason"='Owning package cancellation: '||OLD."bookingNumber","updatedAt"=clock_timestamp() WHERE id=v_row->'source'->>'id';
  ELSE UPDATE "TransportBooking" SET status='CANCELLED',"updatedAt"=clock_timestamp() WHERE id=v_row->'source'->>'id'; END IF;
 END LOOP;
 INSERT INTO "PackageOperationalCancellation" ("bookingId","foreignRefundId","reviewedCancellationId","priorOperations") VALUES (OLD.id,v_refund,v_cancellation,v_prior);
 RETURN NEW;
END $$;
CREATE TRIGGER close_unstarted_package_operations BEFORE UPDATE OR DELETE ON "UmrahBooking" FOR EACH ROW EXECUTE FUNCTION close_unstarted_package_operations();

CREATE FUNCTION protect_closed_package_operation_children() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_old jsonb; v_new jsonb; v_id text; v_link "PackageComponentLink"%ROWTYPE; v_parent "UmrahBooking"%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' THEN v_old:=to_jsonb(OLD); END IF;
 IF TG_OP<>'DELETE' THEN v_new:=to_jsonb(NEW); END IF;
 FOR v_id IN SELECT DISTINCT x FROM unnest(ARRAY[v_old->>'bookingId',v_new->>'bookingId']) x WHERE x IS NOT NULL ORDER BY x LOOP
  SELECT * INTO v_link FROM "PackageComponentLink" WHERE (TG_TABLE_NAME IN ('HotelStaySegment','HotelVoucher') AND "hotelBookingId"=v_id) OR (TG_TABLE_NAME='TransportVoucher' AND "transportBookingId"=v_id);
  IF NOT FOUND THEN CONTINUE; END IF;
  SELECT * INTO STRICT v_parent FROM "UmrahBooking" WHERE id=v_link."bookingId" FOR UPDATE;
  IF v_parent.status='CANCELLED' OR EXISTS(SELECT 1 FROM "PackageOperationalCancellation" WHERE "bookingId"=v_parent.id) THEN RAISE EXCEPTION 'Closed package operational booking cannot acquire or rewrite service history'; END IF;
  IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND v_old->>'bookingId' IS DISTINCT FROM v_new->>'bookingId') THEN RAISE EXCEPTION 'Package operational service history cannot be removed or relinked'; END IF;
 END LOOP;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER protect_closed_package_operation_children BEFORE INSERT OR UPDATE OR DELETE ON "HotelStaySegment" FOR EACH ROW EXECUTE FUNCTION protect_closed_package_operation_children();
CREATE TRIGGER protect_closed_package_operation_children BEFORE INSERT OR UPDATE OR DELETE ON "HotelVoucher" FOR EACH ROW EXECUTE FUNCTION protect_closed_package_operation_children();
CREATE TRIGGER protect_closed_package_operation_children BEFORE INSERT OR UPDATE OR DELETE ON "TransportVoucher" FOR EACH ROW EXECUTE FUNCTION protect_closed_package_operation_children();

CREATE FUNCTION immutable_package_operational_cancellation() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP<>'INSERT' OR pg_trigger_depth()<2 THEN RAISE EXCEPTION 'Package operational cancellation proof is generated by the parent and immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER immutable_package_operational_cancellation BEFORE INSERT OR UPDATE OR DELETE ON "PackageOperationalCancellation" FOR EACH ROW EXECUTE FUNCTION immutable_package_operational_cancellation();
CREATE FUNCTION verify_package_operational_cancellation() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_current jsonb; v_expected jsonb; v_date timestamptz;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM "UmrahBooking" WHERE id=NEW."bookingId" AND status='CANCELLED') THEN RAISE EXCEPTION 'Package operational cancellation parent must be closed'; END IF;
 v_current:=pending_package_operation_evidence(NEW."bookingId",true);
 SELECT jsonb_agg(jsonb_set(value,'{source,status}','"CANCELLED"'::jsonb) ORDER BY ordinality) INTO v_expected FROM jsonb_array_elements(NEW."priorOperations") WITH ORDINALITY;
 IF v_current IS DISTINCT FROM v_expected THEN RAISE EXCEPTION 'Package operational cancellation proof does not reconcile'; END IF;
 IF NEW."foreignRefundId" IS NOT NULL THEN
  SELECT date INTO v_date FROM "InvoiceForeignRefund" WHERE id=NEW."foreignRefundId" AND "bookingId"=NEW."bookingId" AND "sourceKind"='package';
  IF NOT FOUND THEN RAISE EXCEPTION 'Package operational refund identity mismatch'; END IF;
  PERFORM validate_invoice_foreign_refund(NEW."foreignRefundId");
 ELSE
  SELECT (data->>'date')::timestamptz INTO v_date FROM "ReviewedInvoiceCancellation" WHERE id=NEW."reviewedCancellationId" AND data->>'kind'='package' AND data->>'sourceId'=NEW."bookingId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Package operational cancellation identity mismatch'; END IF;
  PERFORM validate_reviewed_cancellation(NEW."reviewedCancellationId",true);
 END IF;
 IF EXISTS(SELECT 1 FROM "PackageComponentLink" l JOIN "HotelBooking" h ON h.id=l."hotelBookingId" WHERE l."bookingId"=NEW."bookingId" AND h."cancelledAt" IS DISTINCT FROM v_date) THEN RAISE EXCEPTION 'Package operational stay cancellation date mismatch'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER verify_package_operational_cancellation AFTER INSERT ON "PackageOperationalCancellation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_package_operational_cancellation();

DO $$ DECLARE v_role text; v_function text; BEGIN
 FOREACH v_role IN ARRAY ARRAY['PUBLIC','anon','authenticated','service_role'] LOOP
  IF v_role='PUBLIC' OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname=v_role) THEN
   EXECUTE format('REVOKE ALL ON "PackageOperationalCancellation" FROM %s',CASE v_role WHEN 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(v_role) END);
   FOREACH v_function IN ARRAY ARRAY['pending_package_operation_evidence(text,boolean)','protect_package_operation_history()','close_unstarted_package_operations()','protect_closed_package_operation_children()','immutable_package_operational_cancellation()','verify_package_operational_cancellation()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM %s',v_function,CASE v_role WHEN 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(v_role) END);
   END LOOP;
  END IF;
 END LOOP;
END $$;
COMMIT;
