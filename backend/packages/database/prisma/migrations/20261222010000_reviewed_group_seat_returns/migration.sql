-- No historical rows are rewritten. Existing unissued-seat release is unchanged.
CREATE FUNCTION validate_refunded_ticket_seat_return() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE s "TicketSeatBooking"%ROWTYPE; v_refund record; expected jsonb; proof_count integer; seat_id text;
BEGIN
 IF TG_TABLE_NAME='TicketSeatBooking' THEN
   IF NEW.status<>'RELEASED' OR OLD.status='RELEASED' THEN RETURN NULL; END IF;
   seat_id:=NEW.id;
 ELSE seat_id:=NEW."entityId"; END IF;
 SELECT * INTO STRICT s FROM "TicketSeatBooking" WHERE id=seat_id;
 IF TG_TABLE_NAME='TicketSeatBooking' AND NOT EXISTS(SELECT 1 FROM "TicketSale" WHERE "seatBookingId"=s.id) THEN RETURN NULL; END IF;
 IF TG_TABLE_NAME='TicketSeatBooking' THEN
   IF OLD.status<>'BOOKED' THEN RAISE EXCEPTION 'Issued seat return requires an active confirmed allocation'; END IF;
 END IF;
 IF s.status<>'RELEASED' OR NOT EXISTS(SELECT 1 FROM "TicketSale" WHERE "seatBookingId"=s.id) THEN RAISE EXCEPTION 'Reviewed seat return requires a released allocated reservation'; END IF;
 IF EXISTS(SELECT 1 FROM "TicketSale" t LEFT JOIN "InvoiceForeignRefund" r ON r."ticketSaleId"=t.id
   LEFT JOIN "ReviewedInvoiceCancellation" c ON c.data->>'kind'='ticket' AND c.data->>'sourceId'=t.id
   WHERE t."seatBookingId"=s.id AND (NOT ((t.status='REFUNDED' AND r.id IS NOT NULL AND c.id IS NULL) OR (t.status='CANCELLED' AND c.id IS NOT NULL AND r.id IS NULL)) OR t."groupId" IS DISTINCT FROM s."groupId" OR t."customerId" IS DISTINCT FROM s."customerId" OR t."branchId" IS DISTINCT FROM s."branchId")) THEN
   RAISE EXCEPTION 'Every allocated ticket requires verified refund evidence before seat return';
 END IF;
 SELECT jsonb_agg(CASE WHEN r.id IS NOT NULL THEN jsonb_build_object('ticketId',t.id,'refundId',r.id) ELSE jsonb_build_object('ticketId',t.id,'cancellationId',c.id) END ORDER BY t.id) INTO expected
 FROM "TicketSale" t LEFT JOIN "InvoiceForeignRefund" r ON r."ticketSaleId"=t.id
 LEFT JOIN "ReviewedInvoiceCancellation" c ON c.data->>'kind'='ticket' AND c.data->>'sourceId'=t.id WHERE t."seatBookingId"=s.id;
 IF jsonb_array_length(expected)>s.seats OR s.seats NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Invalid returned seat quantity'; END IF;
 FOR v_refund IN SELECT r.id,'REFUND' kind FROM "InvoiceForeignRefund" r JOIN "TicketSale" t ON t.id=r."ticketSaleId" WHERE t."seatBookingId"=s.id
   UNION ALL SELECT c.id,'CANCELLATION' FROM "ReviewedInvoiceCancellation" c JOIN "TicketSale" t ON c.data->>'kind'='ticket' AND c.data->>'sourceId'=t.id WHERE t."seatBookingId"=s.id LOOP
   IF v_refund.kind='REFUND' THEN PERFORM validate_invoice_foreign_refund(v_refund.id); ELSE PERFORM validate_reviewed_cancellation(v_refund.id,true); END IF;
 END LOOP;
 SELECT count(*) INTO proof_count FROM "AuditLog" a JOIN "TicketGroup" g ON g.id=s."groupId"
 WHERE a.action='RETURN_REFUNDED_TICKET_SEATS' AND a.entity='TicketSeatBooking' AND a."entityId"=s.id
   AND a.before->>'status'='BOOKED' AND a.after->>'status'='RELEASED'
   AND a.after->>'groupId'=s."groupId" AND a.after->'seats'=to_jsonb(s.seats)
   AND a.after->'refunds'=expected AND length(a.after->>'inventoryReturnReference') BETWEEN 1 AND 200
   AND a.after->>'fingerprint' ~ '^[a-f0-9]{64}$'
   AND (a.before->>'reservedSeats')::integer-(a.after->>'reservedSeats')::integer=s.seats
   AND (a.after->>'reservedSeats')::integer=g."reservedSeats" AND g."reservedSeats">=0 AND g."reservedSeats"<=g."totalSeats";
 IF proof_count<>1 THEN RAISE EXCEPTION 'Reviewed allocation return proof is required'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER verified_refunded_ticket_seat_return AFTER UPDATE ON "TicketSeatBooking"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_refunded_ticket_seat_return();
CREATE CONSTRAINT TRIGGER verified_refunded_ticket_seat_return_audit AFTER INSERT ON "AuditLog"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.action='RETURN_REFUNDED_TICKET_SEATS') EXECUTE FUNCTION validate_refunded_ticket_seat_return();

CREATE FUNCTION freeze_reviewed_ticket_seat_return() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE k text;
BEGIN
 IF TG_TABLE_NAME='AuditLog' THEN
   IF OLD.action='RETURN_REFUNDED_TICKET_SEATS' THEN RAISE EXCEPTION 'Reviewed seat return evidence is immutable'; END IF;
   IF TG_OP='UPDATE' THEN
     IF NEW.action='RETURN_REFUNDED_TICKET_SEATS' THEN RAISE EXCEPTION 'Reviewed seat return evidence cannot replace another audit record'; END IF;
   END IF;
 ELSE
   IF EXISTS(SELECT 1 FROM "AuditLog" WHERE action='RETURN_REFUNDED_TICKET_SEATS' AND entity='TicketSeatBooking' AND "entityId"=OLD.id) THEN
     IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Returned allocation history is immutable'; END IF;
     FOREACH k IN ARRAY ARRAY['id','groupId','customerId','branchId','createdById','seats','status','fingerprint','flightItinerary'] LOOP
       IF to_jsonb(OLD)->k IS DISTINCT FROM to_jsonb(NEW)->k THEN RAISE EXCEPTION 'Returned allocation history is immutable'; END IF;
     END LOOP;
   END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER immutable_reviewed_ticket_seat_return BEFORE UPDATE OR DELETE ON "TicketSeatBooking"
FOR EACH ROW EXECUTE FUNCTION freeze_reviewed_ticket_seat_return();
CREATE TRIGGER immutable_reviewed_ticket_seat_return_audit BEFORE UPDATE OR DELETE ON "AuditLog"
FOR EACH ROW EXECUTE FUNCTION freeze_reviewed_ticket_seat_return();

REVOKE ALL ON FUNCTION validate_refunded_ticket_seat_return(),freeze_reviewed_ticket_seat_return() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON FUNCTION validate_refunded_ticket_seat_return(),freeze_reviewed_ticket_seat_return() FROM %I',r);
 END IF;
END LOOP; END $$;
