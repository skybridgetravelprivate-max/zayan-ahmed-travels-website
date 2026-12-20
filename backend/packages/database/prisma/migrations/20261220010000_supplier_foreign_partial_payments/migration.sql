BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='60s';

CREATE TABLE "SupplierForeignPartialPayment" (
 "id" TEXT PRIMARY KEY,"settlementNumber" TEXT NOT NULL UNIQUE,"fingerprint" VARCHAR(64) NOT NULL,
 "createdById" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "supplierId" TEXT NOT NULL REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "branchId" TEXT NOT NULL REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "originalJournalLineId" TEXT NOT NULL REFERENCES "JournalLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "position" INTEGER NOT NULL CHECK("position" BETWEEN 1 AND 1000),
 "previousId" TEXT UNIQUE REFERENCES "SupplierForeignPartialPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "paymentId" TEXT NOT NULL UNIQUE REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "journalId" TEXT NOT NULL UNIQUE REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "cashAccountId" TEXT NOT NULL REFERENCES "ChartOfAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "differenceAccountId" TEXT REFERENCES "ChartOfAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "sourceReference" VARCHAR(200) NOT NULL CHECK(length("sourceReference")>0),"date" TIMESTAMP(3) NOT NULL,
 "nativeAmount" DECIMAL(18,2) NOT NULL CHECK("nativeAmount">0),
 "bookedPKR" DECIMAL(18,2) NOT NULL CHECK("bookedPKR">=0),
 "paidPKR" DECIMAL(18,2) NOT NULL CHECK("paidPKR">0),
 "gainPKR" DECIMAL(18,2) NOT NULL CHECK("gainPKR">=0),"lossPKR" DECIMAL(18,2) NOT NULL CHECK("lossPKR">=0),
 "pricing" JSONB NOT NULL,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "SupplierPartial_difference" CHECK(("gainPKR"=0 OR "lossPKR"=0) AND "bookedPKR"-"paidPKR"="gainPKR"-"lossPKR")
);
CREATE UNIQUE INDEX "SupplierForeignPartialPayment_originalJournalLineId_positio_key" ON "SupplierForeignPartialPayment"("originalJournalLineId","position");
CREATE INDEX "SupplierForeignPartialPayment_supplierId_branchId_date_idx" ON "SupplierForeignPartialPayment"("supplierId","branchId","date");
CREATE INDEX "SupplierForeignPartialPayment_branchId_idx" ON "SupplierForeignPartialPayment"("branchId");
CREATE INDEX "SupplierForeignPartialPayment_createdById_idx" ON "SupplierForeignPartialPayment"("createdById");
CREATE INDEX "SupplierForeignPartialPayment_cashAccountId_idx" ON "SupplierForeignPartialPayment"("cashAccountId");
CREATE INDEX "SupplierForeignPartialPayment_differenceAccountId_idx" ON "SupplierForeignPartialPayment"("differenceAccountId");
ALTER TABLE "SupplierForeignPartialPayment" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SupplierForeignPartialPayment" FROM PUBLIC;
DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON "SupplierForeignPartialPayment" FROM %I',r); END IF;
END LOOP; END $$;

CREATE FUNCTION supplier_partial_chain_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE prior "SupplierForeignPartialPayment"%ROWTYPE; original record; checked record; source_data jsonb;source_table text;
BEGIN
 SELECT j.id,j.module,j."sourceId" INTO STRICT original FROM "JournalLine" l JOIN "JournalEntry" j ON j.id=l."journalId" WHERE l.id=NEW."originalJournalLineId";
 source_table:=CASE original.module WHEN 'ticket' THEN 'TicketSale' WHEN 'tickets' THEN 'TicketSale' WHEN 'hotel' THEN 'HotelBooking' WHEN 'reservation' THEN 'HotelBooking' WHEN 'umrah' THEN 'UmrahBooking' WHEN 'transport' THEN 'TransportBooking' WHEN 'service' THEN 'ServiceInvoice' WHEN 'visa' THEN 'ServiceInvoice' ELSE NULL END;
 IF source_table IS NULL OR original."sourceId" IS NULL THEN RAISE EXCEPTION 'Original supplier source is unavailable'; END IF;
 -- Match application source -> original-entry -> original-line ordering, including direct SQL callers.
 EXECUTE format('SELECT to_jsonb(s) FROM public.%I s WHERE id=$1 FOR UPDATE',source_table) INTO source_data USING original."sourceId";
 PERFORM id FROM "JournalEntry" WHERE id=original.id FOR SHARE;
 PERFORM id FROM "JournalLine" WHERE id=NEW."originalJournalLineId" FOR UPDATE;
 SELECT j.id,j.module,j."sourceId" INTO STRICT checked FROM "JournalLine" l JOIN "JournalEntry" j ON j.id=l."journalId" WHERE l.id=NEW."originalJournalLineId";
 IF checked.id IS DISTINCT FROM original.id OR checked.module IS DISTINCT FROM original.module OR checked."sourceId" IS DISTINCT FROM original."sourceId" THEN RAISE EXCEPTION 'Original supplier source changed'; END IF;
 IF source_data IS NULL OR source_data->>'deletedAt' IS NOT NULL OR source_data->>'cancelledAt' IS NOT NULL OR coalesce(source_data->>'status','') ~* 'CANCEL|REFUND|REISSU|VOID' OR (source_table='ServiceInvoice' AND source_data->>'status' IS DISTINCT FROM 'POSTED') THEN RAISE EXCEPTION 'Original supplier source is closed'; END IF;
 IF EXISTS(SELECT 1 FROM "SupplierForeignAllocation" WHERE "originalJournalLineId"=NEW."originalJournalLineId") THEN RAISE EXCEPTION 'Original payable already fully allocated'; END IF;
 SELECT * INTO prior FROM "SupplierForeignPartialPayment" WHERE "originalJournalLineId"=NEW."originalJournalLineId" ORDER BY position DESC LIMIT 1;
 IF NEW.position<>coalesce(prior.position,0)+1 OR NEW."previousId" IS DISTINCT FROM prior.id OR (prior.id IS NOT NULL AND NEW.date<prior.date) THEN RAISE EXCEPTION 'Partial supplier allocation chain changed'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER supplier_partial_chain BEFORE INSERT ON "SupplierForeignPartialPayment" FOR EACH ROW EXECUTE FUNCTION supplier_partial_chain_guard();
CREATE FUNCTION supplier_full_after_partial_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM id FROM "JournalLine" WHERE id=NEW."originalJournalLineId" FOR UPDATE;
 IF EXISTS(SELECT 1 FROM "SupplierForeignPartialPayment" WHERE "originalJournalLineId"=NEW."originalJournalLineId") THEN RAISE EXCEPTION 'Complete allocation cannot reuse a partially allocated original'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER supplier_full_after_partial BEFORE INSERT ON "SupplierForeignAllocation" FOR EACH ROW EXECUTE FUNCTION supplier_full_after_partial_guard();

CREATE FUNCTION supplier_partial_evidence_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE s "SupplierForeignPartialPayment"%ROWTYPE; prior "SupplierForeignPartialPayment"%ROWTYPE;
 l "JournalLine"%ROWTYPE; original "JournalEntry"%ROWTYPE; p "Payment"%ROWTYPE; j "JournalEntry"%ROWTYPE;
 q jsonb; b jsonb; a jsonb; cash jsonb; n_before numeric;n_after numeric;book_before numeric;book_after numeric;cash_amount numeric;original_amount numeric;original_rate numeric;actual_rate numeric;
BEGIN
 SELECT * INTO STRICT s FROM "SupplierForeignPartialPayment" WHERE id=NEW.id;
 SELECT * INTO STRICT l FROM "JournalLine" WHERE id=s."originalJournalLineId";
 SELECT * INTO STRICT original FROM "JournalEntry" WHERE id=l."journalId";
 SELECT * INTO STRICT p FROM "Payment" WHERE id=s."paymentId";
 SELECT * INTO STRICT j FROM "JournalEntry" WHERE id=s."journalId";
 IF s."previousId" IS NOT NULL THEN SELECT * INTO STRICT prior FROM "SupplierForeignPartialPayment" WHERE id=s."previousId"; END IF;
 q:=l."foreignPricing";original_amount:=(q->>'amount')::numeric;original_rate:=(q->>'roe')::numeric;
 n_before:=coalesce((prior.pricing->>'allocatedNativeAmount')::numeric,0);n_after:=n_before+s."nativeAmount";
 -- div() retains integer quotient semantics even for amounts beyond float precision.
 -- An intermediate numeric division rounded to a finite scale must not round a tie twice.
 book_before:=CASE WHEN q->>'action'='MULTIPLY' THEN round(n_before*original_rate,2) ELSE div(n_before*100*100000000+div(original_rate*100000000,2),original_rate*100000000)*0.01 END;
 book_after:=CASE WHEN q->>'action'='MULTIPLY' THEN round(n_after*original_rate,2) ELSE div(n_after*100*100000000+div(original_rate*100000000,2),original_rate*100000000)*0.01 END;
 actual_rate:=(s.pricing->'cashQuotation'->>'roe')::numeric;cash_amount:=round(s."nativeAmount"*actual_rate,2);
 b:=jsonb_build_object('version',1,'currency',q->>'currency','action',q->>'action','roe',q->>'roe','amount',to_char(n_before,'FM9999999999999990.00'),'baseAmount',to_char(book_before,'FM9999999999999990.00'));
 a:=jsonb_build_object('version',1,'currency',q->>'currency','action',q->>'action','roe',q->>'roe','amount',to_char(n_after,'FM9999999999999990.00'),'baseAmount',to_char(book_after,'FM9999999999999990.00'));
 cash:=jsonb_build_object('version',1,'currency',q->>'currency','action','MULTIPLY','roe',s.pricing->'cashQuotation'->>'roe','amount',to_char(s."nativeAmount",'FM9999999999999990.00'),'baseAmount',to_char(cash_amount,'FM9999999999999990.00'));
 IF q IS NULL OR q->>'currency' NOT IN('SAR','AED','USD','GBP','QTR','INR') OR (q->>'version') IS DISTINCT FROM '1' OR q->>'action' NOT IN('MULTIPLY','DIVIDE') OR original_amount<=0 OR original_rate<=0 OR (q->>'baseAmount')::numeric<>l.credit
 OR l.debit<>0 OR l."partyType" IS DISTINCT FROM 'supplier' OR l."partyId" IS DISTINCT FROM s."supplierId" OR NOT EXISTS(SELECT 1 FROM "ChartOfAccount" WHERE id=l."accountId" AND code='2100' AND type::text='LIABILITY')
 OR original.kind<>'COST' OR original.status::text<>'POSTED' OR original."branchId" IS DISTINCT FROM s."branchId" OR original.date>s.date OR original.module NOT IN('umrah','ticket','tickets','hotel','reservation','transport','service','visa') OR original."sourceId" IS NULL
 OR n_after>original_amount OR book_after<=0 OR (n_before>0 AND book_before<=0) OR (prior.id IS NOT NULL AND (prior."originalJournalLineId"<>l.id OR prior.position+1<>s.position OR prior.date>s.date OR (prior.pricing->>'allocatedBookedPKR')::numeric<>book_before))
 OR s.position<>coalesce(prior.position,0)+1 OR s."bookedPKR"<>book_after-book_before OR s."paidPKR"<>cash_amount OR actual_rate<=0
 OR (s.pricing->>'version') IS DISTINCT FROM '1' OR (s.pricing->>'basis') IS DISTINCT FROM 'CUMULATIVE_ORIGINAL_CONVERSION' OR (s.pricing->>'direction') IS DISTINCT FROM 'PAYMENT'
 OR s.pricing->'quotation' IS DISTINCT FROM q OR s.pricing->'before' IS DISTINCT FROM b OR s.pricing->'after' IS DISTINCT FROM a OR s.pricing->'cashQuotation' IS DISTINCT FROM cash
 OR (s.pricing->>'nativeAmount') IS DISTINCT FROM to_char(s."nativeAmount",'FM9999999999999990.00')
 OR (s.pricing->>'bookedPKR') IS DISTINCT FROM to_char(s."bookedPKR",'FM9999999999999990.00')
 OR (s.pricing->>'actualPKR') IS DISTINCT FROM to_char(s."paidPKR",'FM9999999999999990.00')
 OR (s.pricing->>'gainPKR') IS DISTINCT FROM to_char(s."gainPKR",'FM9999999999999990.00') OR (s.pricing->>'lossPKR') IS DISTINCT FROM to_char(s."lossPKR",'FM9999999999999990.00')
 OR (s.pricing->>'allocatedNativeAmount') IS DISTINCT FROM to_char(n_after,'FM9999999999999990.00') OR (s.pricing->>'allocatedBookedPKR') IS DISTINCT FROM to_char(book_after,'FM9999999999999990.00')
 OR (s.pricing->>'remainingNativeAmount') IS DISTINCT FROM to_char(original_amount-n_after,'FM9999999999999990.00') OR (s.pricing->>'remainingBookedPKR') IS DISTINCT FROM to_char((q->>'baseAmount')::numeric-book_after,'FM9999999999999990.00')
 OR s.pricing->'complete' IS DISTINCT FROM to_jsonb(n_after=original_amount)
 OR p."journalId" IS DISTINCT FROM s."journalId" OR p.amount<>s."paidPKR" OR p."supplierId" IS DISTINCT FROM s."supplierId" OR p."branchId" IS DISTINCT FROM s."branchId" OR p.date<>s.date OR p.method NOT IN('CASH','BANK')
 OR j.module IS DISTINCT FROM 'supplier-foreign-partial' OR j.kind<>'PAYMENT' OR j.status::text<>'POSTED' OR j."sourceId" IS DISTINCT FROM s.id OR j."branchId" IS DISTINCT FROM s."branchId" OR j.date<>s.date
 OR NOT EXISTS(SELECT 1 FROM "ChartOfAccount" WHERE id=s."cashAccountId" AND code=CASE WHEN p.method='CASH' THEN '1100' ELSE '1200' END AND type::text='ASSET')
 OR ((s."gainPKR"+s."lossPKR">0) IS DISTINCT FROM (s."differenceAccountId" IS NOT NULL))
 OR (s."differenceAccountId" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "ChartOfAccount" WHERE id=s."differenceAccountId" AND type::text=CASE WHEN s."gainPKR">0 THEN 'REVENUE' ELSE 'EXPENSE' END))
 OR NOT EXISTS(SELECT 1 FROM "AuditLog" WHERE entity='SupplierForeignPartialPayment' AND "entityId"=s.id AND action='POST_SUPPLIER_FOREIGN_PARTIAL' AND "userId"=s."createdById" AND after->>'fingerprint'=s.fingerprint)
 THEN RAISE EXCEPTION 'Invalid partial supplier payment evidence'; END IF;
 IF EXISTS(
 WITH expected AS (
  SELECT l."accountId" account,book_after debit,0::numeric credit,'supplier'::text party,s."supplierId" person,a quote
  UNION ALL SELECT l."accountId",0,book_before,'supplier',s."supplierId",b WHERE n_before>0
  UNION ALL SELECT s."cashAccountId",0,s."paidPKR",NULL,NULL,NULL::jsonb
  UNION ALL SELECT s."differenceAccountId",0,s."gainPKR",NULL,NULL,NULL::jsonb WHERE s."gainPKR">0
  UNION ALL SELECT s."differenceAccountId",s."lossPKR",0,NULL,NULL,NULL::jsonb WHERE s."lossPKR">0
 ), actual AS (SELECT "accountId" account,debit,credit,"partyType" party,"partyId" person,"foreignPricing" quote FROM "JournalLine" WHERE "journalId"=s."journalId")
 SELECT * FROM ((SELECT * FROM expected EXCEPT ALL SELECT * FROM actual) UNION ALL (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected)) mismatch
 ) THEN RAISE EXCEPTION 'Partial supplier journal does not match cumulative quotation evidence'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER supplier_partial_evidence AFTER INSERT ON "SupplierForeignPartialPayment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_partial_evidence_guard();
CREATE FUNCTION supplier_partial_journal_owner_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.module='supplier-foreign-partial' AND NOT EXISTS(SELECT 1 FROM "SupplierForeignPartialPayment" WHERE id=NEW."sourceId" AND "journalId"=NEW.id) THEN RAISE EXCEPTION 'Partial supplier journal requires typed payment evidence'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER supplier_partial_journal_owner AFTER INSERT OR UPDATE ON "JournalEntry" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_partial_journal_owner_guard();

CREATE FUNCTION supplier_partial_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE data jsonb;target text;BEGIN
 data:=CASE WHEN TG_OP='INSERT' THEN to_jsonb(NEW) ELSE to_jsonb(OLD) END;target:=data->>'id';
 IF TG_TABLE_NAME='SupplierForeignPartialPayment' THEN RAISE EXCEPTION 'Partial payment history is immutable'; END IF;
 IF TG_TABLE_NAME='Payment' AND EXISTS(SELECT 1 FROM "SupplierForeignPartialPayment" WHERE "paymentId"=target) THEN RAISE EXCEPTION 'Partial supplier payment is immutable'; END IF;
 IF TG_TABLE_NAME='JournalEntry' AND EXISTS(SELECT 1 FROM "SupplierForeignPartialPayment" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" WHERE l."journalId"=target OR s."journalId"=target) THEN RAISE EXCEPTION 'Partial settlement journals are immutable'; END IF;
 IF TG_TABLE_NAME='JournalLine' AND EXISTS(SELECT 1 FROM "SupplierForeignPartialPayment" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" WHERE l."journalId"=data->>'journalId' OR s."journalId"=data->>'journalId' OR (TG_OP='UPDATE' AND (l."journalId"=to_jsonb(NEW)->>'journalId' OR s."journalId"=to_jsonb(NEW)->>'journalId'))) THEN RAISE EXCEPTION 'Partial settlement journal lines are immutable'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;RETURN NEW;
END $$;
CREATE TRIGGER supplier_partial_header_immutable BEFORE UPDATE OR DELETE ON "SupplierForeignPartialPayment" FOR EACH ROW EXECUTE FUNCTION supplier_partial_immutable();
CREATE TRIGGER supplier_partial_payment_immutable BEFORE UPDATE OR DELETE ON "Payment" FOR EACH ROW EXECUTE FUNCTION supplier_partial_immutable();
CREATE TRIGGER supplier_partial_journal_immutable BEFORE UPDATE OR DELETE ON "JournalEntry" FOR EACH ROW EXECUTE FUNCTION supplier_partial_immutable();
CREATE TRIGGER supplier_partial_line_immutable BEFORE INSERT OR UPDATE OR DELETE ON "JournalLine" FOR EACH ROW EXECUTE FUNCTION supplier_partial_immutable();

CREATE FUNCTION supplier_partial_source_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE modules text[];field text;BEGIN
 modules:=CASE TG_TABLE_NAME WHEN 'TicketSale' THEN ARRAY['ticket','tickets'] WHEN 'UmrahBooking' THEN ARRAY['umrah'] WHEN 'HotelBooking' THEN ARRAY['reservation','hotel'] WHEN 'TransportBooking' THEN ARRAY['transport'] ELSE ARRAY['service','visa'] END;
 IF EXISTS(SELECT 1 FROM "SupplierForeignPartialPayment" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=ANY(modules) AND j."sourceId"=OLD.id) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Partially settled source cannot be deleted'; END IF;
  FOREACH field IN ARRAY ARRAY['id','customerId','branchId','supplierId','cost','net','sellingPrice','fare','foreignPricing','invoiceForeignPricing','packageComponents','ticketPricing','tax','discount','currency','exchangeRate','date','deletedAt','invoiceId'] LOOP
   IF to_jsonb(OLD)->field IS DISTINCT FROM to_jsonb(NEW)->field THEN RAISE EXCEPTION 'Partially settled original prices and ownership are immutable'; END IF;
  END LOOP;
  IF ((to_jsonb(OLD)->>'status') IS DISTINCT FROM (to_jsonb(NEW)->>'status') AND coalesce(to_jsonb(NEW)->>'status','') ~* 'CANCEL|REFUND|REISSU|VOID') OR ((to_jsonb(OLD)->'cancelledAt') IS DISTINCT FROM (to_jsonb(NEW)->'cancelledAt') AND to_jsonb(NEW)->>'cancelledAt' IS NOT NULL) THEN RAISE EXCEPTION 'Partial supplier settlement needs a reviewed operational refund'; END IF;
  IF TG_TABLE_NAME='ServiceInvoice' AND to_jsonb(OLD)->'status' IS DISTINCT FROM to_jsonb(NEW)->'status' THEN RAISE EXCEPTION 'Partially settled posted invoice status is immutable'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;
CREATE TRIGGER supplier_partial_source BEFORE UPDATE OR DELETE ON "TicketSale" FOR EACH ROW EXECUTE FUNCTION supplier_partial_source_guard();
CREATE TRIGGER supplier_partial_source BEFORE UPDATE OR DELETE ON "HotelBooking" FOR EACH ROW EXECUTE FUNCTION supplier_partial_source_guard();
CREATE TRIGGER supplier_partial_source BEFORE UPDATE OR DELETE ON "UmrahBooking" FOR EACH ROW EXECUTE FUNCTION supplier_partial_source_guard();
CREATE TRIGGER supplier_partial_source BEFORE UPDATE OR DELETE ON "TransportBooking" FOR EACH ROW EXECUTE FUNCTION supplier_partial_source_guard();
CREATE TRIGGER supplier_partial_source BEFORE UPDATE OR DELETE ON "ServiceInvoice" FOR EACH ROW EXECUTE FUNCTION supplier_partial_source_guard();
CREATE FUNCTION supplier_partial_service_line_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE old_id text;new_id text;BEGIN
 IF TG_OP<>'INSERT' THEN old_id:=OLD."invoiceId";END IF;IF TG_OP<>'DELETE' THEN new_id:=NEW."invoiceId";END IF;
 IF EXISTS(SELECT 1 FROM "SupplierForeignPartialPayment" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module IN('service','visa') AND j."sourceId" IN(old_id,new_id)) THEN RAISE EXCEPTION 'Partial supplier source invoice lines are immutable'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;
CREATE TRIGGER supplier_partial_service_line BEFORE INSERT OR UPDATE OR DELETE ON "ServiceInvoiceLine" FOR EACH ROW EXECUTE FUNCTION supplier_partial_service_line_guard();
CREATE FUNCTION supplier_partial_new_journal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.kind<>'RECEIPT' AND EXISTS(SELECT 1 FROM "SupplierForeignPartialPayment" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=NEW.module AND j."sourceId"=NEW."sourceId") THEN RAISE EXCEPTION 'Partially settled source requires reviewed reversal'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER supplier_partial_new_journal BEFORE INSERT ON "JournalEntry" FOR EACH ROW EXECUTE FUNCTION supplier_partial_new_journal_guard();

DO $$ DECLARE f text;r text;BEGIN
 FOREACH f IN ARRAY ARRAY['supplier_partial_chain_guard','supplier_full_after_partial_guard','supplier_partial_evidence_guard','supplier_partial_journal_owner_guard','supplier_partial_immutable','supplier_partial_source_guard','supplier_partial_service_line_guard','supplier_partial_new_journal_guard'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION public.%I() FROM PUBLIC',f);
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON FUNCTION public.%I() FROM %I',f,r);END IF;END LOOP;
 END LOOP;
END $$;
COMMIT;
