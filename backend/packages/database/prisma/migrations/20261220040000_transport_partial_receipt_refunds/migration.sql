BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='60s';
ALTER TABLE "TransportCancellationLine" ADD COLUMN "foreignPartialReceiptId" TEXT;
ALTER TABLE "TransportCancellationLine" ADD CONSTRAINT "TransportCancellationLine_foreignPartialReceiptId_fkey" FOREIGN KEY("foreignPartialReceiptId") REFERENCES "ForeignPartialReceipt"(id) ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "TransportCancellationLine_foreignPartialReceiptId_key" ON "TransportCancellationLine"("foreignPartialReceiptId");
ALTER TABLE "TransportCancellationLine" DROP CONSTRAINT "TransportCancellationLine_foreign_shape";
ALTER TABLE "TransportCancellationLine" ADD CONSTRAINT "TransportCancellationLine_foreign_shape" CHECK(
 ("foreignPricing" IS NULL AND "foreignAllocationId" IS NULL AND "foreignPartialReceiptId" IS NULL AND "differenceAccountId" IS NULL)
 OR (num_nonnulls("foreignAllocationId","foreignPartialReceiptId")=1 AND jsonb_typeof("foreignPricing")='object' AND coalesce("foreignPricing"->>'version','')='1'));
CREATE OR REPLACE FUNCTION validate_foreign_transport_refund(booking_id text) RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE l public."TransportCancellationLine"%ROWTYPE; h public."TransportCancellationRecord"%ROWTYPE; b public."TransportBooking"%ROWTYPE; i public."TransportInvoice"%ROWTYPE; a record;pr public."ForeignPartialReceipt"%ROWTYPE; receipt_ids text[]; r public."Receipt"%ROWTYPE;
 p jsonb; selling jsonb; buying jsonb; fee jsonb; supplier_fee jsonb; payout jsonb; native_fee numeric; native_cost numeric; native_payout numeric; actual numeric; booked numeric; gain numeric; loss numeric;
 ar_id text; revenue_id text; cash_id text; cogs_id text; ap_id text; original_sale text; original_cost text; link record; j public."JournalEntry"%ROWTYPE; expected_roles integer;
BEGIN
 SELECT * INTO l FROM public."TransportCancellationLine" WHERE "bookingId"=booking_id;
 IF l.id IS NULL OR l."foreignPricing" IS NULL OR num_nonnulls(l."foreignAllocationId",l."foreignPartialReceiptId")<>1 THEN RAISE EXCEPTION 'Reviewed foreign transport refund evidence is missing'; END IF;
 SELECT * INTO h FROM public."TransportCancellationRecord" WHERE id=l."cancellationId";
 SELECT * INTO b FROM public."TransportBooking" WHERE id=booking_id;
 SELECT * INTO i FROM public."TransportInvoice" WHERE id=b."invoiceId";
 IF l."foreignAllocationId" IS NOT NULL THEN
  SELECT id,"originalJournalLineId","receiptId","nativeAmount","bookedPKR","receivedPKR" INTO a FROM "ForeignSettlementAllocation" WHERE id=l."foreignAllocationId";
  receipt_ids:=ARRAY[a."receiptId"];
 ELSE
  SELECT * INTO STRICT pr FROM "ForeignPartialReceipt" WHERE id=l."foreignPartialReceiptId";
  SELECT array_agg("receiptId" ORDER BY position) INTO receipt_ids FROM "ForeignPartialReceipt" WHERE "originalJournalLineId"=pr."originalJournalLineId";
  IF pr.pricing->>'complete' IS DISTINCT FROM 'true' OR EXISTS(SELECT 1 FROM "ForeignPartialReceipt" WHERE "originalJournalLineId"=pr."originalJournalLineId" AND position>pr.position)
    OR EXISTS(SELECT 1 FROM "ForeignSettlementAllocation" WHERE "originalJournalLineId"=pr."originalJournalLineId")
    OR EXISTS(SELECT 1 FROM "ForeignPartialReceipt" pp JOIN "Receipt" rr ON rr.id=pp."receiptId" WHERE pp."originalJournalLineId"=pr."originalJournalLineId" AND (rr."transportBookingId" IS DISTINCT FROM b.id OR pp.date>h.date OR pp."branchId" IS DISTINCT FROM b."branchId" OR pp."customerId" IS DISTINCT FROM b."customerId" OR NOT EXISTS(SELECT 1 FROM "AuditLog" al WHERE al.entity='ForeignPartialReceipt' AND al."entityId"=pp.id AND al.action='POST_FOREIGN_PARTIAL_RECEIPT' AND al."userId"=pp."createdById" AND al.after->>'fingerprint'=pp.fingerprint)))
    THEN RAISE EXCEPTION 'Transport refund installment proof incomplete';END IF;
  SELECT pr.id id,pr."originalJournalLineId" "originalJournalLineId",pr."receiptId" "receiptId",sum(pp."nativeAmount")::numeric(18,2) "nativeAmount",sum(pp."bookedPKR")::numeric(18,2) "bookedPKR",sum(pp."receivedPKR")::numeric(18,2) "receivedPKR" INTO a FROM "ForeignPartialReceipt" pp WHERE pp."originalJournalLineId"=pr."originalJournalLineId";
  IF (SELECT "foreignPricing" FROM "JournalLine" WHERE id=pr."originalJournalLineId") IS DISTINCT FROM pr.pricing->'quotation' OR a."nativeAmount" IS DISTINCT FROM (pr.pricing->'quotation'->>'amount')::numeric OR a."bookedPKR" IS DISTINCT FROM (pr.pricing->'quotation'->>'baseAmount')::numeric OR (SELECT sum(amount) FROM "Receipt" WHERE id=ANY(receipt_ids)) IS DISTINCT FROM b.paid THEN RAISE EXCEPTION 'Transport refund cumulative conversion invalid';END IF;
 END IF;
 SELECT * INTO r FROM public."Receipt" WHERE id=a."receiptId";
 p:=l."foreignPricing";selling:=p->'original'->'selling';buying:=p->'original'->'buying';fee:=p->'customerFee';supplier_fee:=p->'retainedSupplierCost';payout:=p->'payout';
 IF h.id IS NULL OR b.id IS NULL OR i.id IS NULL OR a.id IS NULL OR r.id IS NULL OR h."invoiceId"<>i.id OR h."branchId"<>b."branchId" OR h."originalFingerprint"<>i.fingerprint OR l."customerId" IS DISTINCT FROM b."customerId" OR l."supplierId" IS DISTINCT FROM b."supplierId" OR l."originalSelling"<>b."sellingPrice" OR l."originalCost"<>b.cost OR l."originalPaid"<>b.paid OR b.paid<>b."sellingPrice" OR b."paymentStatus"<>'PAID' OR p->'original' IS DISTINCT FROM b."foreignPricing" OR r."transportBookingId" IS DISTINCT FROM b.id OR (l."foreignAllocationId" IS NOT NULL AND r.amount<>b.paid) OR h.date<i.date OR h.date<r.date OR h.date<>date_trunc('day',h.date) OR l."receiptIds" IS DISTINCT FROM receipt_ids THEN RAISE EXCEPTION 'Foreign transport refund source does not reconcile'; END IF;
 IF (SELECT count(*) FROM public."Receipt" WHERE "transportBookingId"=b.id)<>cardinality(receipt_ids) OR (l."foreignAllocationId" IS NOT NULL AND (SELECT count(*) FROM public."ForeignSettlementAllocation" WHERE "receiptId"=r.id)<>1) OR a."bookedPKR"<>b."sellingPrice" OR a."nativeAmount"<>(selling->>'amount')::numeric OR p->'receipt' IS DISTINCT FROM jsonb_build_object('currency',selling->>'currency','nativeAmount',to_char(a."nativeAmount",'FM9999999999999990.00'),'bookedPKR',to_char(a."bookedPKR",'FM9999999999999990.00'),'actualPKR',to_char(a."receivedPKR",'FM9999999999999990.00')) THEN RAISE EXCEPTION 'Foreign transport refund receipt allocation is invalid'; END IF;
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


CREATE FUNCTION partial_refund_source_transition(v_table text,v_old jsonb,v_new jsonb) RETURNS boolean LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF invoice_refund_source_transition(v_table,v_old,v_new) THEN RETURN true;END IF;
 IF v_table='TransportBooking' AND v_new->>'status'='CANCELLED' AND upper(coalesce(v_old->>'status','')) IN('RESERVED','CONFIRMED') AND v_new->'cancelledAt' IS NOT DISTINCT FROM v_old->'cancelledAt' THEN
  PERFORM validate_foreign_transport_refund(v_old->>'id');RETURN true;
 END IF;
 RETURN false;
END $$;
REVOKE ALL ON FUNCTION partial_refund_source_transition(text,jsonb,jsonb) FROM PUBLIC;
DO $$ DECLARE r text;BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON FUNCTION partial_refund_source_transition(text,jsonb,jsonb) FROM %I',r);END IF;END LOOP;END $$;
CREATE OR REPLACE FUNCTION supplier_partial_source_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE modules text[];field text;BEGIN
 modules:=CASE TG_TABLE_NAME WHEN 'TicketSale' THEN ARRAY['ticket','tickets'] WHEN 'UmrahBooking' THEN ARRAY['umrah'] WHEN 'HotelBooking' THEN ARRAY['reservation','hotel'] WHEN 'TransportBooking' THEN ARRAY['transport'] ELSE ARRAY['service','visa'] END;
 IF EXISTS(SELECT 1 FROM "SupplierForeignPartialPayment" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=ANY(modules) AND j."sourceId"=OLD.id) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Partially settled source cannot be deleted'; END IF;
  FOREACH field IN ARRAY ARRAY['id','customerId','branchId','supplierId','cost','net','sellingPrice','fare','foreignPricing','invoiceForeignPricing','packageComponents','ticketPricing','tax','discount','currency','exchangeRate','date','deletedAt','invoiceId'] LOOP
   IF to_jsonb(OLD)->field IS DISTINCT FROM to_jsonb(NEW)->field THEN RAISE EXCEPTION 'Partially settled original prices and ownership are immutable'; END IF;
  END LOOP;
  IF (((to_jsonb(OLD)->>'status') IS DISTINCT FROM (to_jsonb(NEW)->>'status') AND coalesce(to_jsonb(NEW)->>'status','') ~* 'CANCEL|REFUND|REISSU|VOID') OR ((to_jsonb(OLD)->'cancelledAt') IS DISTINCT FROM (to_jsonb(NEW)->'cancelledAt') AND to_jsonb(NEW)->>'cancelledAt' IS NOT NULL)) AND NOT partial_refund_source_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RAISE EXCEPTION 'Partial supplier settlement needs a reviewed operational refund'; END IF;
  IF TG_TABLE_NAME='ServiceInvoice' AND to_jsonb(OLD)->'status' IS DISTINCT FROM to_jsonb(NEW)->'status' AND NOT partial_refund_source_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RAISE EXCEPTION 'Partially settled posted invoice status is immutable'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;


CREATE OR REPLACE FUNCTION supplier_partial_new_journal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.kind<>'RECEIPT' AND EXISTS(SELECT 1 FROM "SupplierForeignPartialPayment" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=NEW.module AND j."sourceId"=NEW."sourceId") AND NOT EXISTS(SELECT 1 FROM "InvoiceForeignRefund" h WHERE h.snapshot->>'module'=NEW.module AND h.snapshot->>'id'=NEW."sourceId" AND NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a.id=h.id AND a.action='POST_FOREIGN_INVOICE_REFUND')) AND NOT (NEW.module='transport' AND EXISTS(SELECT 1 FROM "TransportCancellationLine" l JOIN "TransportCancellationRecord" h ON h.id=l."cancellationId" WHERE l."bookingId"=NEW."sourceId" AND num_nonnulls(l."foreignAllocationId",l."foreignPartialReceiptId")=1 AND l."foreignPricing" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a.id=h.id AND a.action='CANCEL_AND_REFUND_FOREIGN_TRANSPORT'))) THEN RAISE EXCEPTION 'Partially settled source requires reviewed reversal'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION receipt_partial_source_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE modules text[];field text;BEGIN
 modules:=CASE TG_TABLE_NAME WHEN 'TicketSale' THEN ARRAY['ticket','tickets'] WHEN 'UmrahBooking' THEN ARRAY['umrah'] WHEN 'HotelBooking' THEN ARRAY['reservation','hotel'] WHEN 'TransportBooking' THEN ARRAY['transport'] ELSE ARRAY['service','visa'] END;
 IF EXISTS(SELECT 1 FROM "ForeignPartialReceipt" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=ANY(modules) AND j."sourceId"=OLD.id) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Partially settled source cannot be deleted'; END IF;
  FOREACH field IN ARRAY ARRAY['id','customerId','branchId','supplierId','cost','net','sellingPrice','fare','foreignPricing','invoiceForeignPricing','packageComponents','ticketPricing','tax','discount','currency','exchangeRate','date','deletedAt','invoiceId'] LOOP
   IF to_jsonb(OLD)->field IS DISTINCT FROM to_jsonb(NEW)->field THEN RAISE EXCEPTION 'Partially settled original prices and ownership are immutable'; END IF;
  END LOOP;
  IF (((to_jsonb(OLD)->>'status') IS DISTINCT FROM (to_jsonb(NEW)->>'status') AND coalesce(to_jsonb(NEW)->>'status','') ~* 'CANCEL|REFUND|REISSU|VOID') OR ((to_jsonb(OLD)->'cancelledAt') IS DISTINCT FROM (to_jsonb(NEW)->'cancelledAt') AND to_jsonb(NEW)->>'cancelledAt' IS NOT NULL)) AND NOT partial_refund_source_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RAISE EXCEPTION 'Partial customer settlement needs a reviewed operational refund'; END IF;
  IF TG_TABLE_NAME='ServiceInvoice' AND to_jsonb(OLD)->'status' IS DISTINCT FROM to_jsonb(NEW)->'status' AND NOT partial_refund_source_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RAISE EXCEPTION 'Partially settled posted invoice status is immutable'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;


CREATE OR REPLACE FUNCTION receipt_partial_new_journal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.kind<>'RECEIPT' AND EXISTS(SELECT 1 FROM "ForeignPartialReceipt" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=NEW.module AND j."sourceId"=NEW."sourceId") AND NOT EXISTS(SELECT 1 FROM "InvoiceForeignRefund" h WHERE h.snapshot->>'module'=NEW.module AND h.snapshot->>'id'=NEW."sourceId" AND NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a.id=h.id AND a.action='POST_FOREIGN_INVOICE_REFUND')) AND NOT (NEW.module='transport' AND EXISTS(SELECT 1 FROM "TransportCancellationLine" l JOIN "TransportCancellationRecord" h ON h.id=l."cancellationId" WHERE l."bookingId"=NEW."sourceId" AND num_nonnulls(l."foreignAllocationId",l."foreignPartialReceiptId")=1 AND l."foreignPricing" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a.id=h.id AND a.action='CANCEL_AND_REFUND_FOREIGN_TRANSPORT'))) THEN RAISE EXCEPTION 'Partially settled source requires reviewed reversal'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION supplier_foreign_new_journal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.kind<>'RECEIPT' AND EXISTS(SELECT 1 FROM "SupplierForeignAllocation" a JOIN "JournalLine" l ON l.id=a."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=NEW.module AND j."sourceId"=NEW."sourceId") THEN
  IF NOT EXISTS(SELECT 1 FROM "InvoiceForeignRefund" h WHERE h.snapshot->>'module'=NEW.module AND h.snapshot->>'id'=NEW."sourceId" AND NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a.id=h.id AND a.action='POST_FOREIGN_INVOICE_REFUND'))
   AND NOT (NEW.module='transport' AND EXISTS(SELECT 1 FROM "TransportCancellationLine" l JOIN "TransportCancellationRecord" h ON h.id=l."cancellationId" WHERE l."bookingId"=NEW."sourceId" AND num_nonnulls(l."foreignAllocationId",l."foreignPartialReceiptId")=1 AND l."foreignPricing" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a.id=h.id AND a.action='CANCEL_AND_REFUND_FOREIGN_TRANSPORT')))
   THEN RAISE EXCEPTION 'Supplier-settled source requires reviewed currency reversal';END IF;
 END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION supplier_foreign_new_journal_guard() FROM PUBLIC;


COMMIT;
