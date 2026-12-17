BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='60s';
CREATE TABLE "InvoiceForeignRefund" (
 "id" TEXT NOT NULL,
 "fingerprint" VARCHAR(64) NOT NULL,
 "reference" TEXT NOT NULL,
 "sourceKind" TEXT NOT NULL,
 "ticketSaleId" TEXT,
 "hotelBookingId" TEXT,
 "bookingId" TEXT,
 "serviceInvoiceId" TEXT,
 "branchId" TEXT NOT NULL,
 "createdById" TEXT NOT NULL,
 "cashAccountId" TEXT NOT NULL,
 "date" TIMESTAMP(3) NOT NULL,
 "reason" TEXT NOT NULL,
 "method" TEXT NOT NULL,
 "snapshot" JSONB NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "InvoiceForeignRefund_pkey" PRIMARY KEY("id")
);
ALTER TABLE "InvoiceForeignRefund" ADD CONSTRAINT "InvoiceForeignRefund_ticketSaleId_fkey" FOREIGN KEY("ticketSaleId") REFERENCES "TicketSale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefund" ADD CONSTRAINT "InvoiceForeignRefund_hotelBookingId_fkey" FOREIGN KEY("hotelBookingId") REFERENCES "HotelBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefund" ADD CONSTRAINT "InvoiceForeignRefund_bookingId_fkey" FOREIGN KEY("bookingId") REFERENCES "UmrahBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefund" ADD CONSTRAINT "InvoiceForeignRefund_serviceInvoiceId_fkey" FOREIGN KEY("serviceInvoiceId") REFERENCES "ServiceInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefund" ADD CONSTRAINT "InvoiceForeignRefund_branchId_fkey" FOREIGN KEY("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefund" ADD CONSTRAINT "InvoiceForeignRefund_createdById_fkey" FOREIGN KEY("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefund" ADD CONSTRAINT "InvoiceForeignRefund_cashAccountId_fkey" FOREIGN KEY("cashAccountId") REFERENCES "ChartOfAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "InvoiceForeignRefund_ticketSaleId_key" ON "InvoiceForeignRefund"("ticketSaleId");
CREATE UNIQUE INDEX "InvoiceForeignRefund_hotelBookingId_key" ON "InvoiceForeignRefund"("hotelBookingId");
CREATE UNIQUE INDEX "InvoiceForeignRefund_bookingId_key" ON "InvoiceForeignRefund"("bookingId");
CREATE UNIQUE INDEX "InvoiceForeignRefund_serviceInvoiceId_key" ON "InvoiceForeignRefund"("serviceInvoiceId");
CREATE INDEX "InvoiceForeignRefund_branchId_date_idx" ON "InvoiceForeignRefund"("branchId","date");
ALTER TABLE "InvoiceForeignRefund" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "InvoiceForeignRefund" FROM PUBLIC;
CREATE TABLE "InvoiceForeignRefundLine" (
 "id" TEXT NOT NULL,
 "refundId" TEXT NOT NULL,
 "allocationId" TEXT NOT NULL,
 "costLineId" TEXT,
 "supplierId" TEXT,
 "differenceAccountId" TEXT,
 "pricing" JSONB NOT NULL,
 CONSTRAINT "InvoiceForeignRefundLine_pkey" PRIMARY KEY("id")
);
ALTER TABLE "InvoiceForeignRefundLine" ADD CONSTRAINT "InvoiceForeignRefundLine_refundId_fkey" FOREIGN KEY("refundId") REFERENCES "InvoiceForeignRefund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefundLine" ADD CONSTRAINT "InvoiceForeignRefundLine_allocationId_fkey" FOREIGN KEY("allocationId") REFERENCES "ForeignSettlementAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefundLine" ADD CONSTRAINT "InvoiceForeignRefundLine_costLineId_fkey" FOREIGN KEY("costLineId") REFERENCES "JournalLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefundLine" ADD CONSTRAINT "InvoiceForeignRefundLine_supplierId_fkey" FOREIGN KEY("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefundLine" ADD CONSTRAINT "InvoiceForeignRefundLine_differenceAccountId_fkey" FOREIGN KEY("differenceAccountId") REFERENCES "ChartOfAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "InvoiceForeignRefundLine_allocationId_key" ON "InvoiceForeignRefundLine"("allocationId");
CREATE UNIQUE INDEX "InvoiceForeignRefundLine_costLineId_key" ON "InvoiceForeignRefundLine"("costLineId");
CREATE INDEX "InvoiceForeignRefundLine_refundId_idx" ON "InvoiceForeignRefundLine"("refundId");
ALTER TABLE "InvoiceForeignRefundLine" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "InvoiceForeignRefundLine" FROM PUBLIC;
CREATE TABLE "InvoiceForeignRefundJournal" (
 "id" TEXT NOT NULL,
 "refundId" TEXT NOT NULL,
 "lineId" TEXT,
 "role" TEXT NOT NULL,
 "journalId" TEXT NOT NULL,
 "originalJournalId" TEXT,
 CONSTRAINT "InvoiceForeignRefundJournal_pkey" PRIMARY KEY("id")
);
ALTER TABLE "InvoiceForeignRefundJournal" ADD CONSTRAINT "InvoiceForeignRefundJournal_refundId_fkey" FOREIGN KEY("refundId") REFERENCES "InvoiceForeignRefund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefundJournal" ADD CONSTRAINT "InvoiceForeignRefundJournal_lineId_fkey" FOREIGN KEY("lineId") REFERENCES "InvoiceForeignRefundLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefundJournal" ADD CONSTRAINT "InvoiceForeignRefundJournal_journalId_fkey" FOREIGN KEY("journalId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceForeignRefundJournal" ADD CONSTRAINT "InvoiceForeignRefundJournal_originalJournalId_fkey" FOREIGN KEY("originalJournalId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "InvoiceForeignRefundJournal_journalId_key" ON "InvoiceForeignRefundJournal"("journalId");
CREATE UNIQUE INDEX "InvoiceForeignRefundJournal_originalJournalId_key" ON "InvoiceForeignRefundJournal"("originalJournalId");
CREATE INDEX "InvoiceForeignRefundJournal_refundId_idx" ON "InvoiceForeignRefundJournal"("refundId");
CREATE INDEX "InvoiceForeignRefundJournal_lineId_idx" ON "InvoiceForeignRefundJournal"("lineId");
ALTER TABLE "InvoiceForeignRefundJournal" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "InvoiceForeignRefundJournal" FROM PUBLIC;
ALTER TABLE "InvoiceForeignRefund" ADD CONSTRAINT "InvoiceForeignRefund_one_source" CHECK(num_nonnulls("ticketSaleId","hotelBookingId","bookingId","serviceInvoiceId")=1 AND (CASE "sourceKind" WHEN 'ticket' THEN "ticketSaleId" WHEN 'hotel' THEN "hotelBookingId" WHEN 'package' THEN "bookingId" WHEN 'invoice' THEN "serviceInvoiceId" END) IS NOT NULL AND method IN('CASH','BANK'));
DO $$ DECLARE r text;t text;BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN FOREACH t IN ARRAY ARRAY['InvoiceForeignRefund','InvoiceForeignRefundLine','InvoiceForeignRefundJournal'] LOOP EXECUTE format('REVOKE ALL ON %I FROM %I',t,r);END LOOP;END IF;END LOOP;END $$;
CREATE FUNCTION invoice_refund_leg(a text,d numeric,c numeric,pt text,pi text,q jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('accountId',a,'debit',d::numeric(18,2)::text,'credit',c::numeric(18,2)::text,'partyType',pt,'partyId',pi,'foreignPricing',q);
$$;
REVOKE ALL ON FUNCTION invoice_refund_leg(text,numeric,numeric,text,text,jsonb) FROM PUBLIC;
CREATE FUNCTION assert_invoice_refund_journal(v_journal text,v_expected jsonb,v_refund text,v_kind text) RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE h "InvoiceForeignRefund"%ROWTYPE;j "JournalEntry"%ROWTYPE;
BEGIN
 SELECT * INTO STRICT h FROM "InvoiceForeignRefund" WHERE id=v_refund;SELECT * INTO STRICT j FROM "JournalEntry" WHERE id=v_journal;
 IF j.kind<>v_kind OR j.status::text<>'POSTED' OR j.module IS DISTINCT FROM h.snapshot->>'module' OR j."sourceId" IS DISTINCT FROM h.snapshot->>'id' OR j."branchId" IS DISTINCT FROM h."branchId" OR j.date<>h.date THEN RAISE EXCEPTION 'Invalid invoice refund journal identity';END IF;
 IF EXISTS(WITH expected AS(SELECT value FROM jsonb_array_elements(v_expected)),actual AS(SELECT invoice_refund_leg("accountId",debit,credit,"partyType","partyId","foreignPricing") value FROM "JournalLine" WHERE "journalId"=v_journal)
 SELECT * FROM ((SELECT * FROM expected EXCEPT ALL SELECT * FROM actual)UNION ALL(SELECT * FROM actual EXCEPT ALL SELECT * FROM expected))difference) THEN RAISE EXCEPTION 'Invoice refund journal lines do not match original quotes';END IF;
END $$;
REVOKE ALL ON FUNCTION assert_invoice_refund_journal(text,jsonb,text,text) FROM PUBLIC;

CREATE FUNCTION validate_invoice_foreign_refund(v_id text) RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE h "InvoiceForeignRefund"%ROWTYPE;l "InvoiceForeignRefundLine"%ROWTYPE;a "ForeignSettlementAllocation"%ROWTYPE;
 ar "JournalLine"%ROWTYPE;ap "JournalLine"%ROWTYPE;r "Receipt"%ROWTYPE;j "JournalEntry"%ROWTYPE;link "InvoiceForeignRefundJournal"%ROWTYPE;
 p jsonb;quote jsonb;expected jsonb;fee numeric;retained numeric;payout numeric;gain numeric;loss numeric;native_refund numeric;book_refund numeric;
 v_ar text;v_ap text;v_cogs text;v_revenue text;v_count integer;v_expected_count integer:=0;cash_code text;
BEGIN
 SELECT * INTO STRICT h FROM "InvoiceForeignRefund" WHERE id=v_id;
 SELECT count(*) INTO v_count FROM "InvoiceForeignRefundLine" WHERE "refundId"=v_id;
 IF (v_count BETWEEN 1 AND 100 AND v_count=jsonb_array_length(h.snapshot->'sources') AND h."sourceKind"=h.snapshot->>'kind' AND h.reference=h.snapshot->>'reference' AND h."branchId"=h.snapshot->>'branchId' AND length(h.reason) BETWEEN 1 AND 1000 AND EXISTS(SELECT 1 FROM "AuditLog" WHERE id=h.id AND "userId"=h."createdById" AND entity='InvoiceForeignRefund' AND "entityId"=h.id AND action='POST_FOREIGN_INVOICE_REFUND' AND after->>'fingerprint'=h.fingerprint)) IS NOT TRUE THEN RAISE EXCEPTION 'Invalid invoice refund header';END IF;
 SELECT id INTO STRICT v_ar FROM "ChartOfAccount" WHERE code='1300' AND type::text='ASSET';SELECT id INTO STRICT v_ap FROM "ChartOfAccount" WHERE code='2100' AND type::text='LIABILITY';SELECT id INTO STRICT v_cogs FROM "ChartOfAccount" WHERE code='5100' AND type::text='EXPENSE';SELECT id INTO STRICT v_revenue FROM "ChartOfAccount" WHERE code=h.snapshot->>'revenue' AND type::text='REVENUE';
 cash_code:=CASE h.method WHEN 'CASH' THEN '1100' ELSE '1200' END;
 IF NOT EXISTS(SELECT 1 FROM "ChartOfAccount" WHERE id=h."cashAccountId" AND code=cash_code AND type::text='ASSET') THEN RAISE EXCEPTION 'Invalid refund cash account';END IF;
 FOR l IN SELECT * FROM "InvoiceForeignRefundLine" WHERE "refundId"=v_id LOOP
  p:=l.pricing;SELECT * INTO STRICT a FROM "ForeignSettlementAllocation" WHERE id=l."allocationId";SELECT * INTO STRICT ar FROM "JournalLine" WHERE id=a."originalJournalLineId";SELECT * INTO STRICT j FROM "JournalEntry" WHERE id=ar."journalId";SELECT * INTO STRICT r FROM "Receipt" WHERE id=a."receiptId";
  IF (j.kind='SALE' AND j.status::text='POSTED' AND j."sourceId"=h.snapshot->>'id' AND j.module=h.snapshot->>'module' AND j."branchId"=h."branchId" AND j.date<=h.date AND r.date<=h.date AND ar."accountId"=v_ar AND ar."partyType"='customer' AND ar."partyId"=h.snapshot->>'customerId' AND ar.debit=a."bookedPKR" AND ar.credit=0 AND a."originalQuotation"=ar."foreignPricing" AND a."originalQuotation"->>'action'='MULTIPLY' AND p->>'version'='1' AND p->'original'->>'version'='1' AND p->'original'->>'baseCurrency'='PKR' AND p->'original'->>'rounding'='HALF_UP' AND p->'original'->'selling'=a."originalQuotation"-'version'-'action'
   AND p->'receipt'=jsonb_build_object('currency',a."originalQuotation"->>'currency','nativeAmount',a."nativeAmount"::text,'bookedPKR',a."bookedPKR"::text,'actualPKR',a."receivedPKR"::text)
   AND CASE h."sourceKind" WHEN 'ticket' THEN r."ticketSaleId"=h."ticketSaleId" WHEN 'hotel' THEN r."hotelBookingId"=h."hotelBookingId" WHEN 'package' THEN r."bookingId"=h."bookingId" WHEN 'invoice' THEN r."serviceInvoiceId"=h."serviceInvoiceId" ELSE false END
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(h.snapshot->'sources') s WHERE s->>'allocationId'=l."allocationId" AND s->>'originalLineId'=ar.id AND s->'original'=p->'original' AND s->'receipt'=p->'receipt' AND s->>'supplierId' IS NOT DISTINCT FROM l."supplierId" AND s->>'costLineId' IS NOT DISTINCT FROM l."costLineId")) IS NOT TRUE THEN RAISE EXCEPTION 'Invalid original refund allocation';END IF;
  IF l."costLineId" IS NOT NULL THEN
   SELECT * INTO STRICT ap FROM "JournalLine" WHERE id=l."costLineId";SELECT * INTO STRICT j FROM "JournalEntry" WHERE id=ap."journalId";
   IF (j.kind='COST' AND j.status::text='POSTED' AND j.module=h.snapshot->>'module' AND j."sourceId"=h.snapshot->>'id' AND j."branchId"=h."branchId" AND j.date<=h.date AND ap."accountId"=v_ap AND ap.debit=0 AND ap.credit=(p->'original'->'buying'->>'baseAmount')::numeric AND ap."partyType"='supplier' AND ap."partyId"=l."supplierId" AND ap."foreignPricing"-'version'-'action'=p->'original'->'buying' AND ap."foreignPricing"->>'action'='MULTIPLY') IS NOT TRUE THEN RAISE EXCEPTION 'Invalid original supplier cost';END IF;
  ELSIF ((p->'original'->'buying'->>'baseAmount')::numeric=0 AND (p->'retainedSupplierCost'->>'amount')::numeric=0) IS NOT TRUE THEN RAISE EXCEPTION 'Missing original supplier cost';END IF;
  IF ((p->'customerFee'->>'amount')::numeric BETWEEN 0 AND a."nativeAmount" AND (p->'retainedSupplierCost'->>'amount')::numeric BETWEEN 0 AND (p->'original'->'buying'->>'amount')::numeric AND (p->'payout'->>'roe') ~ '^\d{1,9}(\.\d{1,8})?$' AND (p->'payout'->>'roe')::numeric>0) IS NOT TRUE THEN RAISE EXCEPTION 'Invalid native fees or refund rate';END IF;
  fee:=round((p->'customerFee'->>'amount')::numeric*(p->'original'->'selling'->>'roe')::numeric,2);
  retained:=round((p->'retainedSupplierCost'->>'amount')::numeric*(p->'original'->'buying'->>'roe')::numeric,2);
  native_refund:=a."nativeAmount"-(p->'customerFee'->>'amount')::numeric;payout:=round(native_refund*(p->'payout'->>'roe')::numeric,2);book_refund:=a."bookedPKR"-fee;gain:=greatest(book_refund-payout,0);loss:=greatest(payout-book_refund,0);
  IF ((p->>'refundBookPKR')::numeric=book_refund AND (p->>'gainPKR')::numeric=gain AND (p->>'lossPKR')::numeric=loss AND (p->'customerFee'->>'baseAmount')::numeric=fee AND (p->'retainedSupplierCost'->>'baseAmount')::numeric=retained AND (p->'payout'->>'baseAmount')::numeric=payout AND (p->'payout'->>'amount')::numeric=native_refund
   AND p->'customerFee'->>'currency'=a."originalQuotation"->>'currency' AND p->'customerFee'->>'roe'=a."originalQuotation"->>'roe' AND p->'customerFee'->>'action'='MULTIPLY' AND p->'customerFee'->>'version'='1'
   AND p->'payout'->>'currency'=a."originalQuotation"->>'currency' AND p->'payout'->>'action'='MULTIPLY' AND p->'payout'->>'version'='1'
   AND p->'retainedSupplierCost'->>'currency'=p->'original'->'buying'->>'currency' AND p->'retainedSupplierCost'->>'roe'=p->'original'->'buying'->>'roe' AND p->'retainedSupplierCost'->>'action'='MULTIPLY' AND p->'retainedSupplierCost'->>'version'='1'
   AND ((gain+loss>0)=(l."differenceAccountId" IS NOT NULL))) IS NOT TRUE THEN RAISE EXCEPTION 'Native refund calculation mismatch';END IF;
  IF gain+loss>0 AND NOT EXISTS(SELECT 1 FROM "ChartOfAccount" WHERE id=l."differenceAccountId" AND type::text=CASE WHEN gain>0 THEN 'REVENUE' ELSE 'EXPENSE' END) THEN RAISE EXCEPTION 'Refund difference account classification mismatch';END IF;
  expected:=jsonb_build_array(invoice_refund_leg(v_ar,a."bookedPKR",0,'customer',ar."partyId",a."originalQuotation"));
  IF fee>0 THEN expected:=expected||jsonb_build_array(invoice_refund_leg(v_revenue,0,fee,NULL,NULL,p->'customerFee'));END IF;
  IF payout>0 THEN expected:=expected||jsonb_build_array(invoice_refund_leg(h."cashAccountId",0,payout,NULL,NULL,p->'payout'));END IF;
  IF gain+loss>0 THEN expected:=expected||jsonb_build_array(invoice_refund_leg(l."differenceAccountId",loss,gain,NULL,NULL,NULL));END IF;
  IF (SELECT count(*) FROM "InvoiceForeignRefundJournal" WHERE "refundId"=h.id AND "lineId"=l.id AND role='PAYOUT')<>1 THEN RAISE EXCEPTION 'Missing or duplicate customer payout journal';END IF;
  SELECT * INTO STRICT link FROM "InvoiceForeignRefundJournal" WHERE "refundId"=h.id AND "lineId"=l.id AND role='PAYOUT';IF link."originalJournalId" IS NOT NULL THEN RAISE EXCEPTION 'Unexpected refund original journal link';END IF;PERFORM assert_invoice_refund_journal(link."journalId",expected,h.id,'CUSTOMER_REFUND');v_expected_count:=v_expected_count+1;
  IF retained>0 THEN
   expected:=jsonb_build_array(invoice_refund_leg(v_cogs,retained,0,NULL,NULL,p->'retainedSupplierCost'),invoice_refund_leg(v_ap,0,retained,'supplier',l."supplierId",p->'retainedSupplierCost'));
   IF (SELECT count(*) FROM "InvoiceForeignRefundJournal" WHERE "refundId"=h.id AND "lineId"=l.id AND role='SUPPLIER_FEE')<>1 THEN RAISE EXCEPTION 'Missing supplier retention journal';END IF;SELECT * INTO STRICT link FROM "InvoiceForeignRefundJournal" WHERE "refundId"=h.id AND "lineId"=l.id AND role='SUPPLIER_FEE';IF link."originalJournalId" IS NOT NULL THEN RAISE EXCEPTION 'Unexpected retention original';END IF;PERFORM assert_invoice_refund_journal(link."journalId",expected,h.id,'CANCELLATION_COST');v_expected_count:=v_expected_count+1;
  END IF;
 END LOOP;
 -- Every original SALE/COST is offset once, preserving exact original native metadata and multiplicity.
 FOR j IN SELECT * FROM "JournalEntry" WHERE module=h.snapshot->>'module' AND "sourceId"=h.snapshot->>'id' AND kind IN('SALE','COST') LOOP
  SELECT * INTO STRICT link FROM "InvoiceForeignRefundJournal" WHERE "refundId"=h.id AND "originalJournalId"=j.id;
  IF link.role<>j.kind||'_OFFSET' OR link."lineId" IS NOT NULL THEN RAISE EXCEPTION 'Original offset identity mismatch';END IF;
  SELECT jsonb_agg(invoice_refund_leg("accountId",credit,debit,"partyType","partyId","foreignPricing")) INTO expected FROM "JournalLine" WHERE "journalId"=j.id;
  PERFORM assert_invoice_refund_journal(link."journalId",expected,h.id,'CANCELLATION');v_expected_count:=v_expected_count+1;
 END LOOP;
 IF (SELECT count(*) FROM "InvoiceForeignRefundJournal" WHERE "refundId"=h.id)<>v_expected_count THEN RAISE EXCEPTION 'Unexpected refund journals';END IF;
 IF EXISTS(SELECT 1 FROM "JournalLine" original_ar JOIN "JournalEntry" original_entry ON original_entry.id=original_ar."journalId" WHERE original_entry.kind='SALE' AND original_entry.module=h.snapshot->>'module' AND original_entry."sourceId"=h.snapshot->>'id' AND original_ar."accountId"=v_ar AND NOT EXISTS(SELECT 1 FROM "InvoiceForeignRefundLine" refund_line JOIN "ForeignSettlementAllocation" allocation_row ON allocation_row.id=refund_line."allocationId" WHERE refund_line."refundId"=h.id AND allocation_row."originalJournalLineId"=original_ar.id)) THEN RAISE EXCEPTION 'Refund does not cover complete invoice';END IF;
END $$;
REVOKE ALL ON FUNCTION validate_invoice_foreign_refund(text) FROM PUBLIC;

CREATE FUNCTION deferred_invoice_foreign_refund() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_id text;h "InvoiceForeignRefund"%ROWTYPE;closed boolean:=false;
BEGIN
 v_id:=CASE WHEN TG_TABLE_NAME='InvoiceForeignRefund' THEN to_jsonb(NEW)->>'id' ELSE to_jsonb(NEW)->>'refundId' END;PERFORM validate_invoice_foreign_refund(v_id);SELECT * INTO STRICT h FROM "InvoiceForeignRefund" WHERE id=v_id;
 IF h."sourceKind"='ticket' THEN SELECT status::text='REFUNDED' INTO closed FROM "TicketSale" WHERE id=h."ticketSaleId";
 ELSIF h."sourceKind"='hotel' THEN SELECT status='CANCELLED' AND "cancelledAt"=h.date INTO closed FROM "HotelBooking" WHERE id=h."hotelBookingId";
 ELSIF h."sourceKind"='package' THEN SELECT status::text='CANCELLED' INTO closed FROM "UmrahBooking" WHERE id=h."bookingId";
 ELSE SELECT status='CANCELLED' INTO closed FROM "ServiceInvoice" WHERE id=h."serviceInvoiceId";END IF;
 IF closed IS NOT TRUE THEN RAISE EXCEPTION 'Foreign refund must close its complete source invoice';END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION deferred_invoice_foreign_refund() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER deferred_invoice_foreign_refund_header AFTER INSERT ON "InvoiceForeignRefund" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION deferred_invoice_foreign_refund();
-- One complete deferred check owns the whole new refund. Its mandatory audit seal
-- prevents later line/link inserts, avoiding quadratic full-invoice validation.

CREATE FUNCTION invoice_refund_source_transition(v_table text,v_old jsonb,v_new jsonb) RETURNS boolean LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE h "InvoiceForeignRefund"%ROWTYPE;v_field text;v_status text;v_id text;BEGIN
 v_field:=CASE v_table WHEN 'TicketSale' THEN 'ticketSaleId' WHEN 'HotelBooking' THEN 'hotelBookingId' WHEN 'UmrahBooking' THEN 'bookingId' WHEN 'ServiceInvoice' THEN 'serviceInvoiceId' ELSE NULL END;
 IF v_field IS NULL THEN RETURN false;END IF;
 SELECT * INTO h FROM "InvoiceForeignRefund" WHERE to_jsonb("InvoiceForeignRefund")->>v_field=v_old->>'id';IF NOT FOUND THEN RETURN false;END IF;
 v_status:=CASE WHEN v_table='TicketSale' THEN 'REFUNDED' ELSE 'CANCELLED' END;
 IF v_new->>'status' IS DISTINCT FROM v_status OR (v_table='HotelBooking' AND (v_new->>'cancelledAt')::timestamp IS DISTINCT FROM h.date) THEN RAISE EXCEPTION 'Foreign refund status cannot be reopened';END IF;
 PERFORM validate_invoice_foreign_refund(h.id);RETURN true;
END $$;
REVOKE ALL ON FUNCTION invoice_refund_source_transition(text,jsonb,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION protect_foreign_settled_source() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE tracked boolean;field_name text;BEGIN
 EXECUTE format('SELECT EXISTS(SELECT 1 FROM "Receipt" r JOIN "ForeignSettlementAllocation" a ON a."receiptId"=r.id WHERE r.%I=$1)',TG_ARGV[0]) INTO tracked USING OLD.id;
 IF tracked THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Foreign-settled invoice history cannot be deleted';END IF;
  FOREACH field_name IN ARRAY ARRAY['id','customerId','branchId','supplierId','net','cost','profit','sellingPrice','fare','tax','discount','commission','foreignPricing','invoiceForeignPricing','packageComponents','currency','exchangeRate'] LOOP IF to_jsonb(OLD)->field_name IS DISTINCT FROM to_jsonb(NEW)->field_name THEN RAISE EXCEPTION 'Foreign-settled invoice pricing is immutable';END IF;END LOOP;
  IF (to_jsonb(NEW)->>'status' IS DISTINCT FROM to_jsonb(OLD)->>'status') OR (to_jsonb(NEW)->'cancelledAt' IS DISTINCT FROM to_jsonb(OLD)->'cancelledAt') THEN
   IF invoice_refund_source_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN NULL;
   ELSIF TG_TABLE_NAME='TransportBooking' AND to_jsonb(NEW)->>'status'='CANCELLED' AND upper(coalesce(to_jsonb(OLD)->>'status','')) IN('RESERVED','CONFIRMED') AND to_jsonb(NEW)->'cancelledAt' IS NOT DISTINCT FROM to_jsonb(OLD)->'cancelledAt' THEN PERFORM validate_foreign_transport_refund(OLD.id);
   ELSIF (coalesce(to_jsonb(NEW)->>'status','') ~* 'CANCEL|REFUND|REISSU|VOID') OR to_jsonb(NEW)->>'cancelledAt' IS NOT NULL THEN RAISE EXCEPTION 'Foreign-settled invoice requires reviewed currency refund';END IF;
  END IF;
 END IF;IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION protect_foreign_settled_source() FROM PUBLIC;

CREATE OR REPLACE FUNCTION supplier_foreign_source_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE modules text[];e record;v_transition boolean:=false;BEGIN
 modules:=CASE TG_TABLE_NAME WHEN 'TicketSale' THEN ARRAY['ticket','tickets'] WHEN 'UmrahBooking' THEN ARRAY['umrah'] WHEN 'HotelBooking' THEN ARRAY['reservation','hotel'] WHEN 'TransportBooking' THEN ARRAY['transport'] ELSE ARRAY['service','visa'] END;
 IF EXISTS(SELECT 1 FROM "SupplierForeignAllocation" a JOIN "JournalLine" l ON l.id=a."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=ANY(modules) AND j."sourceId"=OLD.id) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Supplier-settled source cannot be deleted';END IF;
  FOR e IN SELECT * FROM jsonb_each(to_jsonb(OLD)) WHERE key=ANY(ARRAY['id','branchId','supplierId','customerId','cost','net','fare','tax','discount','sellingPrice','foreignPricing','ticketPricing','packageComponents','invoiceForeignPricing','status','cancelledAt','deletedAt','invoiceId']) LOOP
   IF e.value IS DISTINCT FROM to_jsonb(NEW)->e.key THEN
    IF e.key IN('status','cancelledAt') THEN IF NOT v_transition THEN
     IF TG_TABLE_NAME='TransportBooking' AND to_jsonb(NEW)->>'status'='CANCELLED' AND upper(coalesce(to_jsonb(OLD)->>'status','')) IN('RESERVED','CONFIRMED') AND to_jsonb(NEW)->'cancelledAt' IS NOT DISTINCT FROM to_jsonb(OLD)->'cancelledAt' THEN PERFORM validate_foreign_transport_refund(OLD.id);v_transition:=true;
     ELSE v_transition:=invoice_refund_source_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW));END IF;
    END IF;IF NOT v_transition THEN RAISE EXCEPTION 'Supplier-settled invoice requires reviewed currency reversal';END IF;
    ELSE RAISE EXCEPTION 'Supplier-settled commercial evidence is immutable';END IF;
   END IF;
  END LOOP;
 END IF;IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION supplier_foreign_source_guard() FROM PUBLIC;

CREATE OR REPLACE FUNCTION supplier_foreign_new_journal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.kind<>'RECEIPT' AND EXISTS(SELECT 1 FROM "SupplierForeignAllocation" a JOIN "JournalLine" l ON l.id=a."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=NEW.module AND j."sourceId"=NEW."sourceId") THEN
  IF NOT EXISTS(SELECT 1 FROM "InvoiceForeignRefund" h WHERE h.snapshot->>'module'=NEW.module AND h.snapshot->>'id'=NEW."sourceId" AND NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a.id=h.id AND a.action='POST_FOREIGN_INVOICE_REFUND'))
   AND NOT (NEW.module='transport' AND EXISTS(SELECT 1 FROM "TransportCancellationLine" l JOIN "TransportCancellationRecord" h ON h.id=l."cancellationId" WHERE l."bookingId"=NEW."sourceId" AND l."foreignAllocationId" IS NOT NULL AND l."foreignPricing" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a.id=h.id AND a.action='CANCEL_AND_REFUND_FOREIGN_TRANSPORT')))
   THEN RAISE EXCEPTION 'Supplier-settled source requires reviewed currency reversal';END IF;
 END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION supplier_foreign_new_journal_guard() FROM PUBLIC;

CREATE FUNCTION immutable_invoice_foreign_refund() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE data jsonb;other jsonb;h_id text;j_id text;tracked boolean:=false;BEGIN
 data:=CASE WHEN TG_OP='INSERT' THEN to_jsonb(NEW) ELSE to_jsonb(OLD) END;
 IF TG_TABLE_NAME IN('InvoiceForeignRefund','InvoiceForeignRefundLine','InvoiceForeignRefundJournal') THEN
  h_id:=CASE WHEN TG_TABLE_NAME='InvoiceForeignRefund' THEN data->>'id' ELSE data->>'refundId' END;
  IF TG_OP<>'INSERT' OR EXISTS(SELECT 1 FROM "AuditLog" WHERE id=h_id AND action='POST_FOREIGN_INVOICE_REFUND') THEN RAISE EXCEPTION 'Invoice foreign refund evidence is immutable';END IF;
 ELSE
  IF TG_TABLE_NAME='JournalEntry' THEN j_id:=data->>'id';ELSE j_id:=data->>'journalId';END IF;
  SELECT EXISTS(SELECT 1 FROM "InvoiceForeignRefundJournal" WHERE "journalId"=j_id OR "originalJournalId"=j_id) INTO tracked;
  IF TG_OP='UPDATE' AND TG_TABLE_NAME='JournalLine' THEN SELECT tracked OR EXISTS(SELECT 1 FROM "InvoiceForeignRefundJournal" WHERE "journalId"=NEW."journalId" OR "originalJournalId"=NEW."journalId") INTO tracked;END IF;
  IF TG_OP='INSERT' AND TG_TABLE_NAME='JournalEntry' THEN SELECT tracked OR EXISTS(SELECT 1 FROM "InvoiceForeignRefund" h JOIN "AuditLog" a ON a.id=h.id WHERE h.snapshot->>'module'=data->>'module' AND h.snapshot->>'id'=data->>'sourceId' AND a.action='POST_FOREIGN_INVOICE_REFUND') INTO tracked;END IF;
  IF tracked THEN RAISE EXCEPTION 'Invoice refund and original journals are immutable';END IF;
 END IF;IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION immutable_invoice_foreign_refund() FROM PUBLIC;
CREATE TRIGGER immutable_invoice_foreign_refund_header BEFORE INSERT OR UPDATE OR DELETE ON "InvoiceForeignRefund" FOR EACH ROW EXECUTE FUNCTION immutable_invoice_foreign_refund();
CREATE TRIGGER immutable_invoice_foreign_refund_line BEFORE INSERT OR UPDATE OR DELETE ON "InvoiceForeignRefundLine" FOR EACH ROW EXECUTE FUNCTION immutable_invoice_foreign_refund();
CREATE TRIGGER immutable_invoice_foreign_refund_link BEFORE INSERT OR UPDATE OR DELETE ON "InvoiceForeignRefundJournal" FOR EACH ROW EXECUTE FUNCTION immutable_invoice_foreign_refund();
CREATE TRIGGER immutable_invoice_foreign_refund_journal BEFORE INSERT OR UPDATE OR DELETE ON "JournalEntry" FOR EACH ROW EXECUTE FUNCTION immutable_invoice_foreign_refund();
CREATE TRIGGER immutable_invoice_foreign_refund_journal_line BEFORE INSERT OR UPDATE OR DELETE ON "JournalLine" FOR EACH ROW EXECUTE FUNCTION immutable_invoice_foreign_refund();

DO $$ DECLARE r text;f text;BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
 FOREACH f IN ARRAY ARRAY['deferred_invoice_foreign_refund()','invoice_refund_leg(text,numeric,numeric,text,text,jsonb)','assert_invoice_refund_journal(text,jsonb,text,text)','validate_invoice_foreign_refund(text)','invoice_refund_source_transition(text,jsonb,jsonb)','immutable_invoice_foreign_refund()','protect_foreign_settled_source()','supplier_foreign_source_guard()','supplier_foreign_new_journal_guard()'] LOOP EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM %I',f,r);END LOOP;
 END IF;END LOOP;END $$;
CREATE FUNCTION immutable_refunded_invoice_source() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_field text;h_id text;k text;BEGIN
 v_field:=CASE TG_TABLE_NAME WHEN 'TicketSale' THEN 'ticketSaleId' WHEN 'HotelBooking' THEN 'hotelBookingId' WHEN 'UmrahBooking' THEN 'bookingId' ELSE 'serviceInvoiceId' END;
 SELECT h.id INTO h_id FROM "InvoiceForeignRefund" h WHERE to_jsonb(h)->>v_field=OLD.id;
 IF h_id IS NOT NULL THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Refunded invoice history cannot be deleted';END IF;
  FOREACH k IN ARRAY ARRAY['id','customerId','branchId','supplierId','net','cost','profit','sellingPrice','fare','tax','discount','commission','foreignPricing','ticketPricing','invoiceForeignPricing','packageComponents','currency','exchangeRate','paid','paidAmount','balance','paymentStatus','seatBookingId','groupId','entryVoucherId'] LOOP IF to_jsonb(OLD)->k IS DISTINCT FROM to_jsonb(NEW)->k THEN RAISE EXCEPTION 'Refunded invoice financial history is immutable';END IF;END LOOP;
  IF to_jsonb(OLD)->'status' IS DISTINCT FROM to_jsonb(NEW)->'status' OR to_jsonb(OLD)->'cancelledAt' IS DISTINCT FROM to_jsonb(NEW)->'cancelledAt' THEN PERFORM invoice_refund_source_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW));END IF;
  IF TG_TABLE_NAME='UmrahBooking' AND to_jsonb(NEW)->>'workflowStep'<>'Cancelled' THEN RAISE EXCEPTION 'Refunded package workflow cannot be reopened';END IF;
 END IF;IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION immutable_refunded_invoice_source() FROM PUBLIC;
DO $$ DECLARE t text;BEGIN FOREACH t IN ARRAY ARRAY['TicketSale','HotelBooking','UmrahBooking','ServiceInvoice'] LOOP EXECUTE format('CREATE TRIGGER immutable_refunded_invoice_source BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION immutable_refunded_invoice_source()',t);END LOOP;END $$;
CREATE FUNCTION immutable_refunded_service_line() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE a text;b text;BEGIN
 IF TG_OP<>'INSERT' THEN a:=OLD."invoiceId";END IF;IF TG_OP<>'DELETE' THEN b:=NEW."invoiceId";END IF;
 IF EXISTS(SELECT 1 FROM "InvoiceForeignRefund" WHERE "serviceInvoiceId" IN(a,b)) THEN RAISE EXCEPTION 'Refunded invoice lines are immutable';END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION immutable_refunded_service_line() FROM PUBLIC;
CREATE TRIGGER immutable_refunded_service_line BEFORE INSERT OR UPDATE OR DELETE ON "ServiceInvoiceLine" FOR EACH ROW EXECUTE FUNCTION immutable_refunded_service_line();
DO $$ DECLARE r text;BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON FUNCTION immutable_refunded_invoice_source(),immutable_refunded_service_line() FROM %I',r);END IF;END LOOP;END $$;

COMMIT;
