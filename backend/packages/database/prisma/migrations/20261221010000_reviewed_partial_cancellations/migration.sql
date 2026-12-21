BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='60s';

-- An immutable, transaction-bound plan authorizes only its named journals.
-- A deferred constraint independently checks the completed financial evidence.
CREATE TABLE "ReviewedInvoiceCancellation" (
 id text PRIMARY KEY CHECK(id ~ '^fac_[a-f0-9]{64}$'),
 data jsonb NOT NULL CHECK(jsonb_typeof(data)='object'),
 "transactionId" bigint NOT NULL DEFAULT txid_current(),
 "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "ReviewedInvoiceCancellation_source" ON "ReviewedInvoiceCancellation" ((data->>'kind'),(data->>'sourceId'));
ALTER TABLE "ReviewedInvoiceCancellation" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "ReviewedInvoiceCancellation" FROM PUBLIC;

CREATE FUNCTION reviewed_cancellation_journal(v jsonb) RETURNS boolean LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE p jsonb; h "ReviewedInvoiceCancellation"%ROWTYPE;
BEGIN
 SELECT c.* INTO h FROM "ReviewedInvoiceCancellation" c WHERE c."transactionId"=txid_current() AND EXISTS(SELECT 1 FROM jsonb_array_elements(c.data->'journals') x WHERE x->>'id'=v->>'id');
 IF h.id IS NULL THEN RETURN false;END IF;
 SELECT x INTO STRICT p FROM jsonb_array_elements(h.data->'journals') x WHERE x->>'id'=v->>'id';
 IF v->>'kind' IS DISTINCT FROM p->>'kind' OR v->>'module' IS DISTINCT FROM p->>'module' OR v->>'sourceId' IS DISTINCT FROM p->>'sourceId' OR v->>'branchId' IS DISTINCT FROM h.data->>'branchId' OR (v->>'date')::timestamptz IS DISTINCT FROM (h.data->>'date')::timestamptz OR v->>'status'<>'POSTED' THEN RAISE EXCEPTION 'Cancellation journal differs from reviewed plan';END IF;
 RETURN true;
END $$;

CREATE FUNCTION validate_reviewed_cancellation(v_id text,v_final boolean DEFAULT true) RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE h "ReviewedInvoiceCancellation"%ROWTYPE;a "AuditLog"%ROWTYPE;d jsonb;p jsonb;o jsonb;u jsonb;r jsonb;src jsonb;j "JournalEntry"%ROWTYPE;orig "JournalEntry"%ROWTYPE;
 table_name text;receipt_field text;amount_field text;paid_field text;cash_id text;ar_id text;got numeric;booked numeric;native numeric;actual numeric;total numeric:=0;native_quote jsonb;source_line "JournalLine"%ROWTYPE;original_id text;
BEGIN
 SELECT * INTO STRICT h FROM "ReviewedInvoiceCancellation" WHERE id=v_id;d:=h.data;
 IF d->>'kind' NOT IN('invoice','ticket','hotel','package','transport') OR d->>'method' NOT IN('CASH','BANK') OR jsonb_array_length(d->'units') NOT BETWEEN 1 AND 25 OR jsonb_array_length(d->'journals') NOT BETWEEN 1 AND 250 THEN RAISE EXCEPTION 'Invalid reviewed cancellation plan';END IF;
 SELECT * INTO a FROM "AuditLog" WHERE id=v_id;
 IF a.id IS NULL OR a.entity<>'FinanceAction' OR a.action<>'CANCEL_PARTIAL_INVOICE' OR a."userId" IS DISTINCT FROM d->>'userId' OR a."entityId" IS DISTINCT FROM (d->>'kind')||':'||(d->>'sourceId') OR a.after->>'requestHash' IS DISTINCT FROM d->>'requestHash' OR a.after->>'branchId' IS DISTINCT FROM d->>'branchId' OR a.after->>'amountPKR' IS DISTINCT FROM d->>'amountPKR' OR a.after->'evidence'->'payouts' IS DISTINCT FROM d->'payouts' OR a.after->'evidence'->'originalJournals' IS DISTINCT FROM d->'originals' THEN RAISE EXCEPTION 'Cancellation audit proof missing or changed';END IF;
 IF jsonb_array_length(a.after->'journals')<>jsonb_array_length(d->'journals') OR (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(d->'journals') x)<>jsonb_array_length(d->'journals') THEN RAISE EXCEPTION 'Cancellation journal ownership incomplete';END IF;
 SELECT id INTO STRICT cash_id FROM "ChartOfAccount" WHERE code=CASE d->>'method' WHEN 'BANK' THEN '1200' ELSE '1100' END AND type='ASSET';
 SELECT id INTO STRICT ar_id FROM "ChartOfAccount" WHERE code='1300' AND type='ASSET';
 FOR p IN SELECT * FROM jsonb_array_elements(d->'journals') LOOP
  SELECT * INTO j FROM "JournalEntry" WHERE id=p->>'id';
  IF j.id IS NULL OR j.status<>'POSTED' OR j."reversedOfId" IS NOT NULL OR j.kind IS DISTINCT FROM p->>'kind' OR j.module IS DISTINCT FROM p->>'module' OR j."sourceId" IS DISTINCT FROM p->>'sourceId' OR j."branchId" IS DISTINCT FROM d->>'branchId' OR j.date IS DISTINCT FROM (d->>'date')::timestamptz OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(a.after->'journals') x WHERE x->>'id'=j.id) THEN RAISE EXCEPTION 'Cancellation posted journal context differs';END IF;
  IF EXISTS(WITH expected AS (SELECT x->>'accountId' account_id,(x->>'debit')::numeric debit,(x->>'credit')::numeric credit,x->>'partyType' party_type,x->>'partyId' party_id,nullif(x->'foreignPricing','null'::jsonb) quote FROM jsonb_array_elements(p->'lines') x),actual_lines AS (SELECT "accountId",debit,credit,"partyType","partyId","foreignPricing" FROM "JournalLine" WHERE "journalId"=j.id) SELECT 1 FROM ((SELECT * FROM expected EXCEPT ALL SELECT * FROM actual_lines) UNION ALL (SELECT * FROM actual_lines EXCEPT ALL SELECT * FROM expected)) diff) OR (SELECT coalesce(sum(debit-credit),0) FROM "JournalLine" WHERE "journalId"=j.id)<>0 OR (SELECT count(*) FROM "JournalLine" WHERE "journalId"=j.id)<2 THEN RAISE EXCEPTION 'Cancellation journal lines differ from reviewed plan';END IF;
  IF j.kind='CANCELLATION' THEN
   SELECT * INTO orig FROM "JournalEntry" WHERE module=j.module AND "sourceId"=j."sourceId" AND kind IN('SALE','COST') AND id IN(SELECT x->>'id' FROM jsonb_array_elements(d->'originals') x) AND EXISTS(WITH expected AS (SELECT "accountId",credit,debit,"partyType","partyId","foreignPricing" FROM "JournalLine" WHERE "journalId"="JournalEntry".id),actual_lines AS (SELECT "accountId",debit,credit,"partyType","partyId","foreignPricing" FROM "JournalLine" WHERE "journalId"=j.id) SELECT 1 WHERE NOT EXISTS((SELECT * FROM expected EXCEPT ALL SELECT * FROM actual_lines) UNION ALL (SELECT * FROM actual_lines EXCEPT ALL SELECT * FROM expected)));
   IF orig.id IS NULL OR orig.status<>'POSTED' OR orig."branchId" IS DISTINCT FROM j."branchId" THEN RAISE EXCEPTION 'Cancellation must exactly offset a posted original';END IF;
  ELSIF j.kind<>'CUSTOMER_REFUND' THEN RAISE EXCEPTION 'Unexpected cancellation journal role';END IF;
 END LOOP;
 FOR o IN SELECT * FROM jsonb_array_elements(d->'originals') LOOP
  SELECT * INTO orig FROM "JournalEntry" WHERE id=o->>'id';
  IF orig.id IS NULL OR orig.status<>'POSTED' OR orig."branchId" IS DISTINCT FROM d->>'branchId' OR (SELECT count(*) FROM jsonb_array_elements(d->'journals') x WHERE x->>'kind'='CANCELLATION' AND x->>'module'=orig.module AND x->>'sourceId'=orig."sourceId" AND EXISTS(WITH expected AS (SELECT "accountId",credit,debit,"partyType","partyId","foreignPricing" FROM "JournalLine" WHERE "journalId"=orig.id),actual_lines AS (SELECT y->>'accountId',(y->>'debit')::numeric,(y->>'credit')::numeric,y->>'partyType',y->>'partyId',nullif(y->'foreignPricing','null'::jsonb) FROM jsonb_array_elements(x->'lines') y) SELECT 1 WHERE NOT EXISTS((SELECT * FROM expected EXCEPT ALL SELECT * FROM actual_lines) UNION ALL (SELECT * FROM actual_lines EXCEPT ALL SELECT * FROM expected))))<>1 THEN RAISE EXCEPTION 'Every original must have exactly one exact offset';END IF;
 END LOOP;
 FOR u IN SELECT * FROM jsonb_array_elements(d->'units') LOOP
  table_name:=CASE d->>'kind' WHEN 'invoice' THEN 'ServiceInvoice' WHEN 'ticket' THEN 'TicketSale' WHEN 'hotel' THEN 'HotelBooking' WHEN 'package' THEN 'UmrahBooking' ELSE 'TransportBooking' END;
  receipt_field:=CASE d->>'kind' WHEN 'invoice' THEN 'serviceInvoiceId' WHEN 'ticket' THEN 'ticketSaleId' WHEN 'hotel' THEN 'hotelBookingId' WHEN 'package' THEN 'bookingId' ELSE 'transportBookingId' END;
  amount_field:=CASE d->>'kind' WHEN 'transport' THEN 'sellingPrice' ELSE 'net' END;paid_field:=CASE d->>'kind' WHEN 'ticket' THEN 'paidAmount' ELSE 'paid' END;
  EXECUTE format('SELECT to_jsonb(t) FROM %I t WHERE id=$1',table_name) INTO src USING u->>'id';
  IF src IS NULL OR src->>'branchId' IS DISTINCT FROM d->>'branchId' OR src->>'customerId' IS DISTINCT FROM u->>'customerId' OR (src->>amount_field)::numeric IS DISTINCT FROM (u->>'net')::numeric OR (src->>paid_field)::numeric IS DISTINCT FROM (u->>'paid')::numeric OR (src->>'cost')::numeric IS DISTINCT FROM (u->>'cost')::numeric OR (v_final AND src->>'status'<>'CANCELLED') THEN RAISE EXCEPTION 'Cancellation source totals or status do not reconcile';END IF;
  EXECUTE format('SELECT coalesce(sum(amount),0) FROM "Receipt" WHERE %I=$1',receipt_field) INTO got USING u->>'id';
  IF got IS DISTINCT FROM (u->>'paid')::numeric OR (SELECT coalesce(sum((x->>'bookedPKR')::numeric),0) FROM jsonb_array_elements(d->'payouts') x WHERE x->>'sourceId'=u->>'id') IS DISTINCT FROM got OR got<0 OR got>(u->>'net')::numeric THEN RAISE EXCEPTION 'Cancellation receipt history does not reconcile';END IF;
 END LOOP;
 IF (SELECT count(*) FROM jsonb_array_elements(d->'journals') x WHERE x->>'kind'='CUSTOMER_REFUND')<>jsonb_array_length(d->'payouts') THEN RAISE EXCEPTION 'Each collected allocation needs exactly one payout';END IF;
 FOR r IN SELECT * FROM jsonb_array_elements(d->'payouts') LOOP
  booked:=(r->>'bookedPKR')::numeric;native:=(r->>'nativeAmount')::numeric;actual:=(r->>'actualPKR')::numeric;total:=total+actual;
  IF booked<0 OR native<=0 OR actual<=0 OR (r->>'refundROE')::numeric<=0 OR actual<>round(native*(r->>'refundROE')::numeric,2) THEN RAISE EXCEPTION 'Cancellation cash arithmetic invalid';END IF;
  SELECT x->>'id' INTO original_id FROM jsonb_array_elements(d->'originals') x WHERE x->>'kind'='SALE' AND x->>'sourceId'=r->>'sourceId';
  SELECT * INTO source_line FROM "JournalLine" WHERE id=r->>'id' AND "journalId"=original_id AND "accountId"=ar_id AND "partyId"=r->>'customerId' AND "partyType"='customer';
  IF r->>'currency'<>'PKR' THEN
   IF source_line.id IS NULL THEN RAISE EXCEPTION 'Foreign payout original allocation missing';END IF;
   SELECT coalesce(sum(n),0),coalesce(sum(b),0) INTO got,booked FROM (SELECT "nativeAmount" n,"bookedPKR" b FROM "ForeignPartialReceipt" WHERE "originalJournalLineId"=source_line.id UNION ALL SELECT "nativeAmount","bookedPKR" FROM "ForeignSettlementAllocation" WHERE "originalJournalLineId"=source_line.id) receipts;
   IF got<>native OR booked<>(r->>'bookedPKR')::numeric OR source_line."foreignPricing"->>'currency' IS DISTINCT FROM r->>'currency' THEN RAISE EXCEPTION 'Foreign cancellation payout exceeds proved collections';END IF;
  ELSIF native<>booked OR r->>'refundROE'<>'1' THEN RAISE EXCEPTION 'PKR payout must preserve collection';END IF;
  SELECT * INTO j FROM "JournalEntry" WHERE id IN(SELECT x->>'id' FROM jsonb_array_elements(d->'journals') x WHERE x->>'kind'='CUSTOMER_REFUND' AND x->>'sourceId'=r->>'sourceId') AND EXISTS(SELECT 1 FROM "JournalLine" l WHERE l."journalId"="JournalEntry".id AND l."accountId"=cash_id AND l.credit=actual AND l.debit=0 AND l."foreignPricing"->>'currency'=r->>'currency' AND (l."foreignPricing"->>'amount')::numeric=native);
  IF j.id IS NULL OR (SELECT coalesce(sum(l.debit-l.credit),0) FROM "JournalLine" l WHERE l."journalId"=j.id AND l."accountId"=ar_id AND l."partyType"='customer' AND l."partyId"=r->>'customerId')<>(r->>'bookedPKR')::numeric OR EXISTS(SELECT 1 FROM "JournalLine" l JOIN "ChartOfAccount" c ON c.id=l."accountId" WHERE l."journalId"=j.id AND l."accountId" NOT IN(ar_id,cash_id) AND (c.type::text NOT IN('REVENUE','EXPENSE') OR l."partyId" IS NOT NULL)) THEN RAISE EXCEPTION 'Cancellation refund cash or party ledger differs';END IF;
  IF EXISTS(WITH expected AS (
   SELECT ar_id account_id,(r->>'bookedPKR')::numeric debit,0::numeric credit,'customer'::text party_type,r->>'customerId' party_id,nullif(r->'quote','null'::jsonb) quote WHERE (r->>'bookedPKR')::numeric>0
   UNION ALL SELECT cash_id,0::numeric,actual,NULL::text,NULL::text,foreign_refund_quote(r->>'currency',native,r->>'refundROE',actual)
   UNION ALL SELECT r->>'fxAccountId',greatest(actual-(r->>'bookedPKR')::numeric,0),greatest((r->>'bookedPKR')::numeric-actual,0),NULL::text,NULL::text,NULL::jsonb WHERE actual<>(r->>'bookedPKR')::numeric
  ),actual_lines AS (SELECT "accountId",debit,credit,"partyType","partyId","foreignPricing" FROM "JournalLine" WHERE "journalId"=j.id) SELECT 1 FROM ((SELECT * FROM expected EXCEPT ALL SELECT * FROM actual_lines) UNION ALL (SELECT * FROM actual_lines EXCEPT ALL SELECT * FROM expected)) diff) THEN RAISE EXCEPTION 'Cancellation payout must preserve exact cash, FX and native allocation';END IF;
 END LOOP;
 IF total<>(d->>'amountPKR')::numeric THEN RAISE EXCEPTION 'Cancellation total cash differs';END IF;
END $$;

CREATE FUNCTION deferred_reviewed_cancellation() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$ BEGIN PERFORM validate_reviewed_cancellation(NEW.id,true);RETURN NEW;END $$;
CREATE CONSTRAINT TRIGGER reviewed_cancellation_complete AFTER INSERT ON "ReviewedInvoiceCancellation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION deferred_reviewed_cancellation();

CREATE FUNCTION protect_reviewed_cancellation() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE row_data jsonb;other_data jsonb;h "ReviewedInvoiceCancellation"%ROWTYPE;j_id text;is_original boolean;key text;
BEGIN
 IF TG_TABLE_NAME='ReviewedInvoiceCancellation' THEN RAISE EXCEPTION 'Reviewed cancellation plan is immutable';END IF;
 row_data:=CASE WHEN TG_OP='INSERT' THEN to_jsonb(NEW) ELSE to_jsonb(OLD) END;
 IF TG_TABLE_NAME='AuditLog' THEN
  IF TG_OP<>'INSERT' AND (row_data->>'entity'='FinanceAction' OR (TG_OP='UPDATE' AND to_jsonb(NEW)->>'entity'='FinanceAction')) THEN RAISE EXCEPTION 'Financial action audit is immutable';END IF;
 ELSIF TG_TABLE_NAME IN('JournalEntry','JournalLine') THEN
  j_id:=CASE TG_TABLE_NAME WHEN 'JournalEntry' THEN row_data->>'id' ELSE row_data->>'journalId' END;
  FOR h IN SELECT * FROM "ReviewedInvoiceCancellation" c WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(c.data->'journals') x WHERE x->>'id'=j_id) OR EXISTS(SELECT 1 FROM jsonb_array_elements(c.data->'originals') x WHERE x->>'id'=j_id) LOOP
   SELECT EXISTS(SELECT 1 FROM jsonb_array_elements(h.data->'originals') x WHERE x->>'id'=j_id) INTO is_original;
   IF TG_OP<>'INSERT' OR is_original OR h."transactionId"<>txid_current() OR EXISTS(SELECT 1 FROM "AuditLog" WHERE id=h.id) THEN RAISE EXCEPTION 'Cancellation original and posted journals are immutable';END IF;
  END LOOP;
  IF TG_OP='UPDATE' AND TG_TABLE_NAME='JournalLine' AND to_jsonb(NEW)->>'journalId' IS DISTINCT FROM to_jsonb(OLD)->>'journalId' AND EXISTS(SELECT 1 FROM "ReviewedInvoiceCancellation" c WHERE EXISTS(SELECT 1 FROM jsonb_array_elements((c.data->'journals')||(c.data->'originals')) x WHERE x->>'id'=to_jsonb(NEW)->>'journalId')) THEN RAISE EXCEPTION 'Cannot move lines into cancellation evidence';END IF;
 ELSE
  FOR h IN SELECT * FROM "ReviewedInvoiceCancellation" c WHERE c.data->>'kind'=CASE TG_TABLE_NAME WHEN 'ServiceInvoice' THEN 'invoice' WHEN 'TicketSale' THEN 'ticket' WHEN 'HotelBooking' THEN 'hotel' WHEN 'UmrahBooking' THEN 'package' ELSE 'transport' END AND EXISTS(SELECT 1 FROM jsonb_array_elements(c.data->'units') x WHERE x->>'id'=row_data->>'id') LOOP
   IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Cancelled source cannot be deleted';END IF;
   IF h."transactionId"<>txid_current() THEN
    FOREACH key IN ARRAY ARRAY['id','customerId','supplierId','branchId','net','cost','paid','paidAmount','balance','status','cancelledAt','sellingPrice','foreignPricing','invoiceForeignPricing','packageComponents','ticketPricing','invoiceId','deletedAt','fare','tax','discount','commission','currency','exchangeRate','paymentStatus','seatBookingId','groupId','entryVoucherId'] LOOP IF row_data->key IS DISTINCT FROM to_jsonb(NEW)->key THEN RAISE EXCEPTION 'Cancelled financial history cannot be changed';END IF;END LOOP;
   END IF;
  END LOOP;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;
CREATE TRIGGER reviewed_cancellation_plan_immutable BEFORE UPDATE OR DELETE ON "ReviewedInvoiceCancellation" FOR EACH ROW EXECUTE FUNCTION protect_reviewed_cancellation();
CREATE TRIGGER financial_action_audit_immutable BEFORE UPDATE OR DELETE ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION protect_reviewed_cancellation();
CREATE TRIGGER reviewed_cancellation_journal_immutable BEFORE INSERT OR UPDATE OR DELETE ON "JournalEntry" FOR EACH ROW EXECUTE FUNCTION protect_reviewed_cancellation();
CREATE TRIGGER reviewed_cancellation_line_immutable BEFORE INSERT OR UPDATE OR DELETE ON "JournalLine" FOR EACH ROW EXECUTE FUNCTION protect_reviewed_cancellation();
DO $$ DECLARE t text;BEGIN FOREACH t IN ARRAY ARRAY['ServiceInvoice','TicketSale','HotelBooking','UmrahBooking','TransportBooking'] LOOP EXECUTE format('CREATE TRIGGER reviewed_cancellation_source_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION protect_reviewed_cancellation()',t);END LOOP;END $$;

-- Preserve the previous reviewed refund path; the new path is validated before
-- the status transition and once more, including final statuses, at commit.
ALTER FUNCTION invoice_refund_source_transition(text,jsonb,jsonb) RENAME TO invoice_refund_source_transition_before_partial;
CREATE FUNCTION invoice_refund_source_transition(v_table text,v_old jsonb,v_new jsonb) RETURNS boolean LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE h "ReviewedInvoiceCancellation"%ROWTYPE;
BEGIN
 SELECT c.* INTO h FROM "ReviewedInvoiceCancellation" c WHERE c.data->>'kind'=CASE v_table WHEN 'ServiceInvoice' THEN 'invoice' WHEN 'TicketSale' THEN 'ticket' WHEN 'HotelBooking' THEN 'hotel' WHEN 'UmrahBooking' THEN 'package' ELSE 'transport' END AND EXISTS(SELECT 1 FROM jsonb_array_elements(c.data->'units') x WHERE x->>'id'=v_old->>'id');
 IF h.id IS NULL THEN RETURN invoice_refund_source_transition_before_partial(v_table,v_old,v_new);END IF;
 IF v_new->>'status'<>'CANCELLED' OR v_new->'paid' IS DISTINCT FROM v_old->'paid' OR v_new->'paidAmount' IS DISTINCT FROM v_old->'paidAmount' OR (v_table='HotelBooking' AND (v_new->>'cancelledAt')::timestamptz IS DISTINCT FROM (h.data->>'date')::timestamptz) THEN RAISE EXCEPTION 'Reviewed cancellation cannot be reopened or rewritten';END IF;
 PERFORM validate_reviewed_cancellation(h.id,false);RETURN true;
END $$;

-- Journal guards retain their original behavior unless an exact, immutable
-- journal plan exists in this same transaction. The deferred check is mandatory.
DO $$ DECLARE f text;definition text;BEGIN
 FOREACH f IN ARRAY ARRAY['supplier_partial_new_journal_guard','receipt_partial_new_journal_guard','supplier_foreign_new_journal_guard'] LOOP
  SELECT pg_get_functiondef(to_regprocedure('public.'||f||'()')) INTO STRICT definition;
  definition:=regexp_replace(definition,'BEGIN','BEGIN IF reviewed_cancellation_journal(to_jsonb(NEW)) THEN RETURN NEW;END IF;');
  EXECUTE definition;
 END LOOP;
END $$;
-- The legacy transport supplier guard has an early special case; prefer the
-- shared, reviewed transition when this new whole-invoice cancellation exists.
DO $$ DECLARE definition text;BEGIN
 SELECT pg_get_functiondef('public.supplier_foreign_source_guard()'::regprocedure) INTO definition;
 definition:=replace(definition,'IF TG_TABLE_NAME=''TransportBooking'' AND','IF TG_TABLE_NAME=''TransportBooking'' AND NOT EXISTS(SELECT 1 FROM "ReviewedInvoiceCancellation" c WHERE c.data->>''kind''=''transport'' AND EXISTS(SELECT 1 FROM jsonb_array_elements(c.data->''units'') x WHERE x->>''id''=OLD.id)) AND');
 EXECUTE definition;
END $$;

DO $$ DECLARE r text;f text;BEGIN
 FOREACH r IN ARRAY ARRAY['PUBLIC','anon','authenticated'] LOOP
  IF r='PUBLIC' OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON "ReviewedInvoiceCancellation" FROM %s',CASE r WHEN 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(r) END);
   FOREACH f IN ARRAY ARRAY['reviewed_cancellation_journal(jsonb)','validate_reviewed_cancellation(text,boolean)','deferred_reviewed_cancellation()','protect_reviewed_cancellation()','invoice_refund_source_transition(text,jsonb,jsonb)','invoice_refund_source_transition_before_partial(text,jsonb,jsonb)'] LOOP EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM %s',f,CASE r WHEN 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(r) END);END LOOP;
  END IF;
 END LOOP;
END $$;
COMMIT;
