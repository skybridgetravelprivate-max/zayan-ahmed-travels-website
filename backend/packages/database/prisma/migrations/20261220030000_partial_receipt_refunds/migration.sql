BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='60s';
-- Legacy complete-allocation evidence remains unchanged. Installments reference their genuine final receipt.
ALTER TABLE "InvoiceForeignRefundLine" ALTER COLUMN "allocationId" DROP NOT NULL;
ALTER TABLE "InvoiceForeignRefundLine" ADD COLUMN "partialReceiptId" TEXT;
ALTER TABLE "InvoiceForeignRefundLine" ADD CONSTRAINT "InvoiceForeignRefundLine_partialReceiptId_fkey" FOREIGN KEY("partialReceiptId") REFERENCES "ForeignPartialReceipt"(id) ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "InvoiceForeignRefundLine_partialReceiptId_key" ON "InvoiceForeignRefundLine"("partialReceiptId");
ALTER TABLE "InvoiceForeignRefundLine" ADD CONSTRAINT "InvoiceForeignRefundLine_one_receipt_evidence" CHECK(num_nonnulls("allocationId","partialReceiptId")=1);
CREATE OR REPLACE FUNCTION validate_invoice_foreign_refund(v_id text) RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE h "InvoiceForeignRefund"%ROWTYPE;l "InvoiceForeignRefundLine"%ROWTYPE;a record;v_partial "ForeignPartialReceipt"%ROWTYPE;v_ids jsonb;v_receipt_ids text[];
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
  p:=l.pricing;
  IF l."allocationId" IS NOT NULL THEN
   SELECT id,"originalJournalLineId","receiptId","originalQuotation","nativeAmount","bookedPKR","receivedPKR" INTO STRICT a FROM "ForeignSettlementAllocation" WHERE id=l."allocationId";
  ELSE
   SELECT * INTO STRICT v_partial FROM "ForeignPartialReceipt" WHERE id=l."partialReceiptId";
   SELECT jsonb_agg(id ORDER BY position),array_agg("receiptId" ORDER BY position) INTO v_ids,v_receipt_ids FROM "ForeignPartialReceipt" WHERE "originalJournalLineId"=v_partial."originalJournalLineId";
   IF v_partial.pricing->>'complete' IS DISTINCT FROM 'true' OR EXISTS(SELECT 1 FROM "ForeignPartialReceipt" WHERE "originalJournalLineId"=v_partial."originalJournalLineId" AND position>v_partial.position)
    OR EXISTS(SELECT 1 FROM "ForeignSettlementAllocation" WHERE "originalJournalLineId"=v_partial."originalJournalLineId")
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(h.snapshot->'sources') s WHERE s->>'partialReceiptId'=v_partial.id AND s->'partialReceiptIds'=v_ids)
    OR EXISTS(SELECT 1 FROM "ForeignPartialReceipt" p2 WHERE p2."originalJournalLineId"=v_partial."originalJournalLineId" AND (p2.date>h.date OR p2."customerId" IS DISTINCT FROM h.snapshot->>'customerId' OR p2."branchId" IS DISTINCT FROM h."branchId" OR NOT EXISTS(SELECT 1 FROM "AuditLog" al WHERE al."entityId"=p2.id AND al.entity='ForeignPartialReceipt' AND al.action='POST_FOREIGN_PARTIAL_RECEIPT' AND al."userId"=p2."createdById" AND al.after->>'fingerprint'=p2.fingerprint)))
    OR EXISTS(SELECT 1 FROM "Receipt" rr WHERE rr.id=ANY(v_receipt_ids) AND CASE h."sourceKind" WHEN 'ticket' THEN rr."ticketSaleId" IS DISTINCT FROM h."ticketSaleId" WHEN 'hotel' THEN rr."hotelBookingId" IS DISTINCT FROM h."hotelBookingId" WHEN 'package' THEN rr."bookingId" IS DISTINCT FROM h."bookingId" WHEN 'invoice' THEN rr."serviceInvoiceId" IS DISTINCT FROM h."serviceInvoiceId" ELSE true END)
    THEN RAISE EXCEPTION 'Refund installment evidence is incomplete or changed';END IF;
   SELECT v_partial.id id,v_partial."originalJournalLineId" "originalJournalLineId",v_partial."receiptId" "receiptId",v_partial.pricing->'quotation' "originalQuotation",sum(p2."nativeAmount")::numeric(18,2) "nativeAmount",sum(p2."bookedPKR")::numeric(18,2) "bookedPKR",sum(p2."receivedPKR")::numeric(18,2) "receivedPKR" INTO a FROM "ForeignPartialReceipt" p2 WHERE p2."originalJournalLineId"=v_partial."originalJournalLineId";
   IF a."nativeAmount" IS DISTINCT FROM (a."originalQuotation"->>'amount')::numeric OR a."bookedPKR" IS DISTINCT FROM (a."originalQuotation"->>'baseAmount')::numeric THEN RAISE EXCEPTION 'Refund requires complete original installment conversion';END IF;
  END IF;SELECT * INTO STRICT ar FROM "JournalLine" WHERE id=a."originalJournalLineId";SELECT * INTO STRICT j FROM "JournalEntry" WHERE id=ar."journalId";SELECT * INTO STRICT r FROM "Receipt" WHERE id=a."receiptId";
  IF (j.kind='SALE' AND j.status::text='POSTED' AND j."sourceId"=h.snapshot->>'id' AND j.module=h.snapshot->>'module' AND j."branchId"=h."branchId" AND j.date<=h.date AND r.date<=h.date AND ar."accountId"=v_ar AND ar."partyType"='customer' AND ar."partyId"=h.snapshot->>'customerId' AND ar.debit=a."bookedPKR" AND ar.credit=0 AND a."originalQuotation"=ar."foreignPricing" AND a."originalQuotation"->>'action'='MULTIPLY' AND p->>'version'='1' AND p->'original'->>'version'='1' AND p->'original'->>'baseCurrency'='PKR' AND p->'original'->>'rounding'='HALF_UP' AND p->'original'->'selling'=a."originalQuotation"-'version'-'action'
   AND p->'receipt'=jsonb_build_object('currency',a."originalQuotation"->>'currency','nativeAmount',a."nativeAmount"::text,'bookedPKR',a."bookedPKR"::text,'actualPKR',a."receivedPKR"::text)
   AND CASE h."sourceKind" WHEN 'ticket' THEN r."ticketSaleId"=h."ticketSaleId" WHEN 'hotel' THEN r."hotelBookingId"=h."hotelBookingId" WHEN 'package' THEN r."bookingId"=h."bookingId" WHEN 'invoice' THEN r."serviceInvoiceId"=h."serviceInvoiceId" ELSE false END
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(h.snapshot->'sources') s WHERE s->>'allocationId'=coalesce(l."allocationId",l."partialReceiptId") AND s->>'originalLineId'=ar.id AND s->'original'=p->'original' AND s->'receipt'=p->'receipt' AND s->>'supplierId' IS NOT DISTINCT FROM l."supplierId" AND s->>'costLineId' IS NOT DISTINCT FROM l."costLineId")) IS NOT TRUE THEN RAISE EXCEPTION 'Invalid original refund allocation';END IF;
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
 IF EXISTS(SELECT 1 FROM "JournalLine" original_ar JOIN "JournalEntry" original_entry ON original_entry.id=original_ar."journalId" WHERE original_entry.kind='SALE' AND original_entry.module=h.snapshot->>'module' AND original_entry."sourceId"=h.snapshot->>'id' AND original_ar."accountId"=v_ar AND NOT EXISTS(SELECT 1 FROM "InvoiceForeignRefundLine" refund_line LEFT JOIN "ForeignSettlementAllocation" allocation_row ON allocation_row.id=refund_line."allocationId" LEFT JOIN "ForeignPartialReceipt" partial_row ON partial_row.id=refund_line."partialReceiptId" WHERE refund_line."refundId"=h.id AND coalesce(allocation_row."originalJournalLineId",partial_row."originalJournalLineId")=original_ar.id)) THEN RAISE EXCEPTION 'Refund does not cover complete invoice';END IF;
END $$;
REVOKE ALL ON FUNCTION validate_invoice_foreign_refund(text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION supplier_partial_source_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE modules text[];field text;BEGIN
 modules:=CASE TG_TABLE_NAME WHEN 'TicketSale' THEN ARRAY['ticket','tickets'] WHEN 'UmrahBooking' THEN ARRAY['umrah'] WHEN 'HotelBooking' THEN ARRAY['reservation','hotel'] WHEN 'TransportBooking' THEN ARRAY['transport'] ELSE ARRAY['service','visa'] END;
 IF EXISTS(SELECT 1 FROM "SupplierForeignPartialPayment" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=ANY(modules) AND j."sourceId"=OLD.id) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Partially settled source cannot be deleted'; END IF;
  FOREACH field IN ARRAY ARRAY['id','customerId','branchId','supplierId','cost','net','sellingPrice','fare','foreignPricing','invoiceForeignPricing','packageComponents','ticketPricing','tax','discount','currency','exchangeRate','date','deletedAt','invoiceId'] LOOP
   IF to_jsonb(OLD)->field IS DISTINCT FROM to_jsonb(NEW)->field THEN RAISE EXCEPTION 'Partially settled original prices and ownership are immutable'; END IF;
  END LOOP;
  IF (((to_jsonb(OLD)->>'status') IS DISTINCT FROM (to_jsonb(NEW)->>'status') AND coalesce(to_jsonb(NEW)->>'status','') ~* 'CANCEL|REFUND|REISSU|VOID') OR ((to_jsonb(OLD)->'cancelledAt') IS DISTINCT FROM (to_jsonb(NEW)->'cancelledAt') AND to_jsonb(NEW)->>'cancelledAt' IS NOT NULL)) AND NOT invoice_refund_source_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RAISE EXCEPTION 'Partial supplier settlement needs a reviewed operational refund'; END IF;
  IF TG_TABLE_NAME='ServiceInvoice' AND to_jsonb(OLD)->'status' IS DISTINCT FROM to_jsonb(NEW)->'status' AND NOT invoice_refund_source_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RAISE EXCEPTION 'Partially settled posted invoice status is immutable'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION supplier_partial_new_journal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.kind<>'RECEIPT' AND EXISTS(SELECT 1 FROM "SupplierForeignPartialPayment" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=NEW.module AND j."sourceId"=NEW."sourceId") AND NOT EXISTS(SELECT 1 FROM "InvoiceForeignRefund" h WHERE h.snapshot->>'module'=NEW.module AND h.snapshot->>'id'=NEW."sourceId" AND NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a.id=h.id AND a.action='POST_FOREIGN_INVOICE_REFUND')) THEN RAISE EXCEPTION 'Partially settled source requires reviewed reversal'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION receipt_partial_source_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE modules text[];field text;BEGIN
 modules:=CASE TG_TABLE_NAME WHEN 'TicketSale' THEN ARRAY['ticket','tickets'] WHEN 'UmrahBooking' THEN ARRAY['umrah'] WHEN 'HotelBooking' THEN ARRAY['reservation','hotel'] WHEN 'TransportBooking' THEN ARRAY['transport'] ELSE ARRAY['service','visa'] END;
 IF EXISTS(SELECT 1 FROM "ForeignPartialReceipt" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=ANY(modules) AND j."sourceId"=OLD.id) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Partially settled source cannot be deleted'; END IF;
  FOREACH field IN ARRAY ARRAY['id','customerId','branchId','customerId','cost','net','sellingPrice','fare','foreignPricing','invoiceForeignPricing','packageComponents','ticketPricing','tax','discount','currency','exchangeRate','date','deletedAt','invoiceId'] LOOP
   IF to_jsonb(OLD)->field IS DISTINCT FROM to_jsonb(NEW)->field THEN RAISE EXCEPTION 'Partially settled original prices and ownership are immutable'; END IF;
  END LOOP;
  IF (((to_jsonb(OLD)->>'status') IS DISTINCT FROM (to_jsonb(NEW)->>'status') AND coalesce(to_jsonb(NEW)->>'status','') ~* 'CANCEL|REFUND|REISSU|VOID') OR ((to_jsonb(OLD)->'cancelledAt') IS DISTINCT FROM (to_jsonb(NEW)->'cancelledAt') AND to_jsonb(NEW)->>'cancelledAt' IS NOT NULL)) AND NOT invoice_refund_source_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RAISE EXCEPTION 'Partial customer settlement needs a reviewed operational refund'; END IF;
  IF TG_TABLE_NAME='ServiceInvoice' AND to_jsonb(OLD)->'status' IS DISTINCT FROM to_jsonb(NEW)->'status' AND NOT invoice_refund_source_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RAISE EXCEPTION 'Partially settled posted invoice status is immutable'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION receipt_partial_new_journal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.kind<>'RECEIPT' AND EXISTS(SELECT 1 FROM "ForeignPartialReceipt" s JOIN "JournalLine" l ON l.id=s."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=NEW.module AND j."sourceId"=NEW."sourceId") AND NOT EXISTS(SELECT 1 FROM "InvoiceForeignRefund" h WHERE h.snapshot->>'module'=NEW.module AND h.snapshot->>'id'=NEW."sourceId" AND NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a.id=h.id AND a.action='POST_FOREIGN_INVOICE_REFUND')) THEN RAISE EXCEPTION 'Partially settled source requires reviewed reversal'; END IF;
 RETURN NEW;
END $$;

COMMIT;
