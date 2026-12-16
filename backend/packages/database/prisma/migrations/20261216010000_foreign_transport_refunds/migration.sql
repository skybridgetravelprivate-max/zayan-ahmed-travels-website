BEGIN;
-- Reviewed, complete quoted transport refund evidence; legacy PKR rows retain their contract.
ALTER TABLE "TransportCancellationLine" ADD COLUMN "differenceAccountId" TEXT, ADD COLUMN "foreignAllocationId" TEXT, ADD COLUMN "foreignPricing" JSONB;
CREATE UNIQUE INDEX "TransportCancellationLine_foreignAllocationId_key" ON "TransportCancellationLine"("foreignAllocationId");
ALTER TABLE "TransportCancellationLine" ADD CONSTRAINT "TransportCancellationLine_foreignAllocationId_fkey" FOREIGN KEY ("foreignAllocationId") REFERENCES "ForeignSettlementAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TransportCancellationLine" ADD CONSTRAINT "TransportCancellationLine_differenceAccountId_fkey" FOREIGN KEY ("differenceAccountId") REFERENCES "ChartOfAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TransportCancellationLine" ADD CONSTRAINT "TransportCancellationLine_foreign_shape" CHECK (
 ("foreignPricing" IS NULL AND "foreignAllocationId" IS NULL AND "differenceAccountId" IS NULL)
 OR ("foreignAllocationId" IS NOT NULL AND jsonb_typeof("foreignPricing")='object' AND coalesce("foreignPricing"->>'version','')='1')
);

CREATE FUNCTION foreign_refund_quote(currency text,amount numeric,roe text,base numeric) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('version',1,'action','MULTIPLY','currency',currency,'amount',to_char(amount,'FM9999999999999990.00'),'roe',roe,'baseAmount',to_char(base,'FM9999999999999990.00'));
$$;
REVOKE ALL ON FUNCTION foreign_refund_quote(text,numeric,text,numeric) FROM PUBLIC;

CREATE FUNCTION validate_foreign_transport_refund(booking_id text) RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE l public."TransportCancellationLine"%ROWTYPE; h public."TransportCancellationRecord"%ROWTYPE; b public."TransportBooking"%ROWTYPE; i public."TransportInvoice"%ROWTYPE; a public."ForeignSettlementAllocation"%ROWTYPE; r public."Receipt"%ROWTYPE;
 p jsonb; selling jsonb; buying jsonb; fee jsonb; supplier_fee jsonb; payout jsonb; native_fee numeric; native_cost numeric; native_payout numeric; actual numeric; booked numeric; gain numeric; loss numeric;
 ar_id text; revenue_id text; cash_id text; cogs_id text; ap_id text; original_sale text; original_cost text; link record; j public."JournalEntry"%ROWTYPE; expected_roles integer;
BEGIN
 SELECT * INTO l FROM public."TransportCancellationLine" WHERE "bookingId"=booking_id;
 IF l.id IS NULL OR l."foreignPricing" IS NULL OR l."foreignAllocationId" IS NULL THEN RAISE EXCEPTION 'Reviewed foreign transport refund evidence is missing'; END IF;
 SELECT * INTO h FROM public."TransportCancellationRecord" WHERE id=l."cancellationId";
 SELECT * INTO b FROM public."TransportBooking" WHERE id=booking_id;
 SELECT * INTO i FROM public."TransportInvoice" WHERE id=b."invoiceId";
 SELECT * INTO a FROM public."ForeignSettlementAllocation" WHERE id=l."foreignAllocationId";
 SELECT * INTO r FROM public."Receipt" WHERE id=a."receiptId";
 p:=l."foreignPricing";selling:=p->'original'->'selling';buying:=p->'original'->'buying';fee:=p->'customerFee';supplier_fee:=p->'retainedSupplierCost';payout:=p->'payout';
 IF h.id IS NULL OR b.id IS NULL OR i.id IS NULL OR a.id IS NULL OR r.id IS NULL OR h."invoiceId"<>i.id OR h."branchId"<>b."branchId" OR h."originalFingerprint"<>i.fingerprint OR l."customerId" IS DISTINCT FROM b."customerId" OR l."supplierId" IS DISTINCT FROM b."supplierId" OR l."originalSelling"<>b."sellingPrice" OR l."originalCost"<>b.cost OR l."originalPaid"<>b.paid OR b.paid<>b."sellingPrice" OR b."paymentStatus"<>'PAID' OR p->'original' IS DISTINCT FROM b."foreignPricing" OR r."transportBookingId" IS DISTINCT FROM b.id OR r.amount<>b.paid OR h.date<i.date OR h.date<r.date OR h.date<>date_trunc('day',h.date) OR l."receiptIds" IS DISTINCT FROM ARRAY[r.id] THEN RAISE EXCEPTION 'Foreign transport refund source does not reconcile'; END IF;
 IF (SELECT count(*) FROM public."Receipt" WHERE "transportBookingId"=b.id)<>1 OR (SELECT count(*) FROM public."ForeignSettlementAllocation" WHERE "receiptId"=r.id)<>1 OR a."bookedPKR"<>b."sellingPrice" OR a."nativeAmount"<>(selling->>'amount')::numeric OR p->'receipt' IS DISTINCT FROM jsonb_build_object('currency',selling->>'currency','nativeAmount',to_char(a."nativeAmount",'FM9999999999999990.00'),'bookedPKR',to_char(a."bookedPKR",'FM9999999999999990.00'),'actualPKR',to_char(a."receivedPKR",'FM9999999999999990.00')) THEN RAISE EXCEPTION 'Foreign transport refund receipt allocation is invalid'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public."AuditLog" WHERE id=h.id AND action='CANCEL_AND_REFUND_FOREIGN_TRANSPORT' AND entity='TransportInvoice' AND "entityId"=i.id AND "userId"=h."createdById" AND "after"->>'version'='3' AND "after"->>'requestHash'=h."requestHash" AND "after"->>'cancellationId'=h.id) THEN RAISE EXCEPTION 'Foreign transport refund audit evidence is missing'; END IF;
 native_fee:=(fee->>'amount')::numeric;native_cost:=(supplier_fee->>'amount')::numeric;native_payout:=(payout->>'amount')::numeric;actual:=(payout->>'baseAmount')::numeric;booked:=l."originalPaid"-l."customerFee";gain:=(p->>'gainPKR')::numeric;loss:=(p->>'lossPKR')::numeric;
 IF native_fee IS NULL OR native_cost IS NULL OR native_payout IS NULL OR actual IS NULL OR booked IS NULL OR gain IS NULL OR loss IS NULL OR native_fee<0 OR native_fee>(selling->>'amount')::numeric OR native_cost<0 OR native_cost>(buying->>'amount')::numeric OR native_payout<>(selling->>'amount')::numeric-native_fee OR coalesce(payout->>'roe','')!~'^[0-9]{1,9}(\.[0-9]{1,8})?$' OR (payout->>'roe')::numeric<=0 OR actual<>round(native_payout*(payout->>'roe')::numeric,2) OR l."customerFee"<>round(native_fee*(selling->>'roe')::numeric,2) OR l."supplierFee"<>round(native_cost*(buying->>'roe')::numeric,2) OR l."refundAmount"<>booked OR (p->>'refundBookPKR')::numeric<>booked OR gain<>greatest(booked-actual,0) OR loss<>greatest(actual-booked,0) OR (native_fee>0 AND l."customerFee"=0) OR (native_cost>0 AND l."supplierFee"=0) OR (native_payout>0 AND actual=0) THEN RAISE EXCEPTION 'Foreign transport refund arithmetic does not reconcile'; END IF;
 IF fee IS DISTINCT FROM foreign_refund_quote(selling->>'currency',native_fee,selling->>'roe',l."customerFee") OR supplier_fee IS DISTINCT FROM foreign_refund_quote(buying->>'currency',native_cost,buying->>'roe',l."supplierFee") OR payout IS DISTINCT FROM foreign_refund_quote(selling->>'currency',native_payout,payout->>'roe',actual) THEN RAISE EXCEPTION 'Foreign transport refund nominal quotes are invalid'; END IF;
 SELECT id INTO ar_id FROM public."ChartOfAccount" WHERE code='1300';SELECT id INTO revenue_id FROM public."ChartOfAccount" WHERE code='4400';SELECT id INTO cash_id FROM public."ChartOfAccount" WHERE code=CASE h.method WHEN 'BANK' THEN '1200' ELSE '1100' END;SELECT id INTO cogs_id FROM public."ChartOfAccount" WHERE code='5100';SELECT id INTO ap_id FROM public."ChartOfAccount" WHERE code='2100';
 IF NOT EXISTS (SELECT 1 FROM public."ChartOfAccount" WHERE id=ar_id AND type='ASSET') OR NOT EXISTS (SELECT 1 FROM public."ChartOfAccount" WHERE id=cash_id AND type='ASSET') OR NOT EXISTS (SELECT 1 FROM public."ChartOfAccount" WHERE id=revenue_id AND type='REVENUE') OR NOT EXISTS (SELECT 1 FROM public."ChartOfAccount" WHERE id=cogs_id AND type='EXPENSE') OR NOT EXISTS (SELECT 1 FROM public."ChartOfAccount" WHERE id=ap_id AND type='LIABILITY') OR (gain+loss=0 AND l."differenceAccountId" IS NOT NULL) OR (gain+loss>0 AND NOT EXISTS (SELECT 1 FROM public."ChartOfAccount" WHERE id=l."differenceAccountId" AND type::text=CASE WHEN gain>0 THEN 'REVENUE' ELSE 'EXPENSE' END)) THEN RAISE EXCEPTION 'Foreign transport refund ledger mapping is invalid'; END IF;
 SELECT id INTO original_sale FROM public."JournalEntry" WHERE module='transport' AND "sourceId"=b.id AND kind='SALE' AND status='POSTED';SELECT id INTO original_cost FROM public."JournalEntry" WHERE module='transport' AND "sourceId"=b.id AND kind='COST' AND status='POSTED';
 IF (SELECT count(*) FROM public."JournalEntry" WHERE module='transport' AND "sourceId"=b.id AND kind='SALE')<>1 OR (SELECT count(*) FROM public."JournalEntry" WHERE module='transport' AND "sourceId"=b.id AND kind='COST')<>(CASE WHEN b.cost>0 THEN 1 ELSE 0 END) OR original_sale IS NULL OR (b.cost>0 AND original_cost IS NULL) OR NOT EXISTS (SELECT 1 FROM public."JournalLine" WHERE id=a."originalJournalLineId" AND "journalId"=original_sale AND "accountId"=ar_id AND debit=b."sellingPrice" AND credit=0 AND "partyType"='customer' AND "partyId"=b."customerId") THEN RAISE EXCEPTION 'Foreign transport refund original sale is invalid'; END IF;
 expected_roles:=2+CASE WHEN b.cost>0 THEN 1 ELSE 0 END+CASE WHEN l."supplierFee">0 THEN 1 ELSE 0 END;
 IF (SELECT count(*) FROM public."TransportCancellationJournalLink" WHERE "lineId"=l.id)<>expected_roles THEN RAISE EXCEPTION 'Foreign transport refund journal roles are incomplete'; END IF;
 FOR link IN SELECT * FROM public."TransportCancellationJournalLink" WHERE "lineId"=l.id LOOP
  SELECT * INTO j FROM public."JournalEntry" WHERE id=link."journalId";
  IF j.id IS NULL OR j.status<>'POSTED' OR j.module<>'transport' OR j."sourceId" IS DISTINCT FROM b.id OR j."branchId" IS DISTINCT FROM h."branchId" OR j.date<>h.date OR j."reversedOfId" IS NOT NULL THEN RAISE EXCEPTION 'Foreign transport refund journal context is invalid'; END IF;
  IF link.role IN ('SALE_OFFSET','COST_OFFSET') THEN
   IF j.kind<>'CANCELLATION' OR link."originalJournalId" IS DISTINCT FROM (CASE link.role WHEN 'SALE_OFFSET' THEN original_sale ELSE original_cost END) OR EXISTS (WITH expected AS (SELECT "accountId",credit,debit,"partyType","partyId","foreignPricing" FROM public."JournalLine" WHERE "journalId"=link."originalJournalId"),actual_rows AS (SELECT "accountId",debit,credit,"partyType","partyId","foreignPricing" FROM public."JournalLine" WHERE "journalId"=j.id) SELECT 1 FROM ((SELECT * FROM expected EXCEPT ALL SELECT * FROM actual_rows) UNION ALL (SELECT * FROM actual_rows EXCEPT ALL SELECT * FROM expected)) difference) THEN RAISE EXCEPTION 'Foreign transport refund offset does not preserve its original'; END IF;
  ELSIF link.role='REFUND' THEN
   IF j.kind<>'CUSTOMER_REFUND' OR link."originalJournalId" IS NOT NULL OR EXISTS (
    WITH expected AS (
     SELECT ar_id AS account_id,l."originalSelling" AS debit,0::numeric AS credit,'customer'::text AS party_type,l."customerId" AS party_id,foreign_refund_quote(selling->>'currency',(selling->>'amount')::numeric,selling->>'roe',l."originalSelling") AS quote
     UNION ALL SELECT revenue_id,0::numeric,l."customerFee",NULL::text,NULL::text,fee WHERE l."customerFee">0
     UNION ALL SELECT cash_id,0::numeric,actual,NULL::text,NULL::text,payout WHERE actual>0
     UNION ALL SELECT l."differenceAccountId",loss,gain,NULL::text,NULL::text,NULL::jsonb WHERE gain+loss>0
    ),actual_rows AS (SELECT "accountId",debit,credit,"partyType","partyId","foreignPricing" FROM public."JournalLine" WHERE "journalId"=j.id)
    SELECT 1 FROM ((SELECT * FROM expected EXCEPT ALL SELECT * FROM actual_rows) UNION ALL (SELECT * FROM actual_rows EXCEPT ALL SELECT * FROM expected)) difference
   ) THEN RAISE EXCEPTION 'Foreign transport refund actual cash journal does not reconcile'; END IF;
  ELSIF link.role='SUPPLIER_FEE' AND l."supplierFee">0 THEN
   IF j.kind<>'CANCELLATION_COST' OR link."originalJournalId" IS NOT NULL OR EXISTS (
    WITH expected AS (SELECT cogs_id AS account_id,l."supplierFee" AS debit,0::numeric AS credit,NULL::text AS party_type,NULL::text AS party_id,supplier_fee AS quote UNION ALL SELECT ap_id,0::numeric,l."supplierFee",'supplier'::text,l."supplierId",supplier_fee),actual_rows AS (SELECT "accountId",debit,credit,"partyType","partyId","foreignPricing" FROM public."JournalLine" WHERE "journalId"=j.id)
    SELECT 1 FROM ((SELECT * FROM expected EXCEPT ALL SELECT * FROM actual_rows) UNION ALL (SELECT * FROM actual_rows EXCEPT ALL SELECT * FROM expected)) difference
   ) THEN RAISE EXCEPTION 'Foreign transport retained supplier cost is invalid'; END IF;
  ELSE RAISE EXCEPTION 'Unexpected foreign transport refund journal role'; END IF;
 END LOOP;
END; $$;
REVOKE ALL ON FUNCTION validate_foreign_transport_refund(text) FROM PUBLIC;

CREATE FUNCTION deferred_foreign_transport_refund() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE target_id text; line_row record;
BEGIN
 IF TG_TABLE_NAME='TransportCancellationLine' THEN target_id:=to_jsonb(NEW)->>'id'; ELSE target_id:=to_jsonb(NEW)->>'lineId'; END IF;
 SELECT * INTO line_row FROM public."TransportCancellationLine" WHERE id=target_id;
 IF line_row."foreignPricing" IS NOT NULL THEN
  PERFORM validate_foreign_transport_refund(line_row."bookingId");
  IF EXISTS (SELECT 1 FROM public."TransportCancellationLine" l JOIN public."TransportBooking" b ON b.id=l."bookingId" WHERE l."cancellationId"=line_row."cancellationId" AND (l."foreignPricing" IS NULL OR b.status<>'CANCELLED')) OR (SELECT count(*) FROM public."TransportCancellationLine" WHERE "cancellationId"=line_row."cancellationId")<>(SELECT count(*) FROM public."TransportBooking" b JOIN public."TransportCancellationRecord" h ON h."invoiceId"=b."invoiceId" WHERE h.id=line_row."cancellationId") THEN RAISE EXCEPTION 'Quoted transport refund must cover the complete cancelled invoice'; END IF;
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION deferred_foreign_transport_refund() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER deferred_foreign_transport_refund_line AFTER INSERT ON "TransportCancellationLine" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION deferred_foreign_transport_refund();
CREATE CONSTRAINT TRIGGER deferred_foreign_transport_refund_journal AFTER INSERT ON "TransportCancellationJournalLink" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION deferred_foreign_transport_refund();

CREATE FUNCTION immutable_foreign_transport_refund() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE row_json jsonb; tracked boolean:=false; header_id text; journal_id text;
BEGIN
 row_json:=CASE WHEN TG_OP='INSERT' THEN to_jsonb(NEW) ELSE to_jsonb(OLD) END;
 IF TG_TABLE_NAME='TransportCancellationLine' THEN
  tracked:=row_json->'foreignPricing' IS NOT NULL AND row_json->'foreignPricing'<>'null'::jsonb;header_id:=row_json->>'cancellationId';
 ELSIF TG_TABLE_NAME='TransportCancellationRecord' THEN
  header_id:=row_json->>'id';SELECT EXISTS (SELECT 1 FROM public."TransportCancellationLine" WHERE "cancellationId"=header_id AND "foreignPricing" IS NOT NULL) INTO tracked;
 ELSIF TG_TABLE_NAME='TransportCancellationJournalLink' THEN
  SELECT "cancellationId","foreignPricing" IS NOT NULL INTO header_id,tracked FROM public."TransportCancellationLine" WHERE id=row_json->>'lineId';
 ELSE
  journal_id:=CASE WHEN TG_TABLE_NAME='JournalEntry' THEN row_json->>'id' ELSE row_json->>'journalId' END;
  SELECT EXISTS (SELECT 1 FROM public."TransportCancellationJournalLink" j JOIN public."TransportCancellationLine" l ON l.id=j."lineId" WHERE j."journalId"=journal_id AND l."foreignPricing" IS NOT NULL) INTO tracked;
  IF TG_TABLE_NAME='JournalEntry' AND TG_OP='INSERT' AND row_json->>'module'='transport' THEN
   SELECT tracked OR EXISTS (SELECT 1 FROM public."TransportCancellationLine" l JOIN public."AuditLog" a ON a.id=l."cancellationId" WHERE l."bookingId"=row_json->>'sourceId' AND l."foreignPricing" IS NOT NULL AND a.action='CANCEL_AND_REFUND_FOREIGN_TRANSPORT') INTO tracked;
  END IF;
 END IF;
 IF TG_OP='UPDATE' THEN
  IF TG_TABLE_NAME='TransportCancellationLine' AND to_jsonb(NEW)->'foreignPricing' IS NOT NULL AND to_jsonb(NEW)->'foreignPricing'<>'null'::jsonb THEN tracked:=true; END IF;
  IF TG_TABLE_NAME='TransportCancellationJournalLink' THEN SELECT tracked OR EXISTS (SELECT 1 FROM public."TransportCancellationLine" WHERE id=to_jsonb(NEW)->>'lineId' AND "foreignPricing" IS NOT NULL) INTO tracked; END IF;
  IF TG_TABLE_NAME='JournalLine' THEN
   SELECT tracked OR EXISTS (SELECT 1 FROM public."TransportCancellationJournalLink" j JOIN public."TransportCancellationLine" l ON l.id=j."lineId" WHERE j."journalId"=to_jsonb(NEW)->>'journalId' AND l."foreignPricing" IS NOT NULL) OR EXISTS (SELECT 1 FROM public."ForeignSettlementAllocation" a JOIN public."JournalLine" original ON original.id=a."originalJournalLineId" WHERE original."journalId"=to_jsonb(NEW)->>'journalId') OR EXISTS (SELECT 1 FROM public."ForeignSettlementAllocation" a JOIN public."Receipt" r ON r.id=a."receiptId" WHERE r."journalId"=to_jsonb(NEW)->>'journalId') OR EXISTS (SELECT 1 FROM public."ForeignSettlement" WHERE "fxJournalId"=to_jsonb(NEW)->>'journalId') INTO tracked;
  END IF;
 END IF;
 IF tracked THEN
  IF TG_OP<>'INSERT' OR TG_TABLE_NAME IN ('JournalEntry','JournalLine') OR EXISTS (SELECT 1 FROM public."AuditLog" WHERE id=header_id AND action='CANCEL_AND_REFUND_FOREIGN_TRANSPORT') THEN RAISE EXCEPTION 'Recorded foreign transport refund financial evidence is immutable'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION immutable_foreign_transport_refund() FROM PUBLIC;
CREATE TRIGGER immutable_foreign_transport_refund_header BEFORE UPDATE OR DELETE ON "TransportCancellationRecord" FOR EACH ROW EXECUTE FUNCTION immutable_foreign_transport_refund();
CREATE TRIGGER immutable_foreign_transport_refund_line BEFORE INSERT OR UPDATE OR DELETE ON "TransportCancellationLine" FOR EACH ROW EXECUTE FUNCTION immutable_foreign_transport_refund();
CREATE TRIGGER immutable_foreign_transport_refund_link BEFORE INSERT OR UPDATE OR DELETE ON "TransportCancellationJournalLink" FOR EACH ROW EXECUTE FUNCTION immutable_foreign_transport_refund();
CREATE TRIGGER immutable_foreign_transport_refund_journal BEFORE INSERT OR UPDATE OR DELETE ON "JournalEntry" FOR EACH ROW EXECUTE FUNCTION immutable_foreign_transport_refund();
CREATE TRIGGER immutable_foreign_transport_refund_journal_line BEFORE INSERT OR UPDATE OR DELETE ON "JournalLine" FOR EACH ROW EXECUTE FUNCTION immutable_foreign_transport_refund();


CREATE OR REPLACE FUNCTION protect_foreign_settled_source() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE tracked boolean; field_name text;
BEGIN
 EXECUTE format('SELECT EXISTS (SELECT 1 FROM public."Receipt" r JOIN public."ForeignSettlementAllocation" a ON a."receiptId"=r.id WHERE r.%I=$1)',TG_ARGV[0]) INTO tracked USING OLD.id;
 IF tracked THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Foreign-settled invoice history cannot be deleted'; END IF;
  FOREACH field_name IN ARRAY ARRAY['id','customerId','branchId','supplierId','net','cost','profit','sellingPrice','fare','tax','discount','commission','foreignPricing','invoiceForeignPricing','packageComponents','currency','exchangeRate'] LOOP
   IF to_jsonb(OLD)->field_name IS DISTINCT FROM to_jsonb(NEW)->field_name THEN RAISE EXCEPTION 'Foreign-settled invoice pricing is immutable'; END IF;
  END LOOP;
  IF (to_jsonb(NEW)->>'status' IS DISTINCT FROM to_jsonb(OLD)->>'status' AND coalesce(to_jsonb(NEW)->>'status','') ~* 'CANCEL|REFUND|REISSU|VOID') OR (to_jsonb(NEW)->'cancelledAt' IS DISTINCT FROM to_jsonb(OLD)->'cancelledAt' AND to_jsonb(NEW)->>'cancelledAt' IS NOT NULL) THEN
   IF TG_TABLE_NAME='TransportBooking' AND to_jsonb(NEW)->>'status'='CANCELLED' AND upper(coalesce(to_jsonb(OLD)->>'status','')) IN ('RESERVED','CONFIRMED') AND to_jsonb(NEW)->'cancelledAt' IS NOT DISTINCT FROM to_jsonb(OLD)->'cancelledAt' THEN
    PERFORM validate_foreign_transport_refund(OLD.id);
   ELSE RAISE EXCEPTION 'Foreign-settled invoice requires a reviewed currency refund workflow'; END IF;
  END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION protect_foreign_settled_source() FROM PUBLIC;

COMMIT;
