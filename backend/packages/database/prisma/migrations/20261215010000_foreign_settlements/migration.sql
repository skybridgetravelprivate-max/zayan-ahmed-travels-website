-- CreateTable
CREATE TABLE "ForeignSettlement" (
    "id" TEXT NOT NULL,
    "settlementNumber" TEXT NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "customerId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "roe" VARCHAR(18) NOT NULL,
    "nativeAmount" DECIMAL(18,2) NOT NULL,
    "bookedPKR" DECIMAL(18,2) NOT NULL,
    "receivedPKR" DECIMAL(18,2) NOT NULL,
    "gainPKR" DECIMAL(18,2) NOT NULL,
    "lossPKR" DECIMAL(18,2) NOT NULL,
    "method" TEXT NOT NULL,
    "cashAccountId" TEXT NOT NULL,
    "gainAccountId" TEXT,
    "lossAccountId" TEXT,
    "fxJournalId" TEXT,
    "pricing" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ForeignSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ForeignSettlementAllocation" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "originalJournalLineId" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "nativeAmount" DECIMAL(18,2) NOT NULL,
    "bookedPKR" DECIMAL(18,2) NOT NULL,
    "receivedPKR" DECIMAL(18,2) NOT NULL,
    "originalQuotation" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ForeignSettlementAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ForeignSettlement_settlementNumber_key" ON "ForeignSettlement"("settlementNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ForeignSettlement_fxJournalId_key" ON "ForeignSettlement"("fxJournalId");

-- CreateIndex
CREATE INDEX "ForeignSettlement_customerId_date_idx" ON "ForeignSettlement"("customerId", "date");

-- CreateIndex
CREATE INDEX "ForeignSettlement_branchId_date_idx" ON "ForeignSettlement"("branchId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "ForeignSettlementAllocation_originalJournalLineId_key" ON "ForeignSettlementAllocation"("originalJournalLineId");

-- CreateIndex
CREATE INDEX "ForeignSettlementAllocation_receiptId_idx" ON "ForeignSettlementAllocation"("receiptId");

-- CreateIndex
CREATE INDEX "ForeignSettlementAllocation_settlementId_idx" ON "ForeignSettlementAllocation"("settlementId");

-- AddForeignKey
ALTER TABLE "ForeignSettlement" ADD CONSTRAINT "ForeignSettlement_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForeignSettlement" ADD CONSTRAINT "ForeignSettlement_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForeignSettlement" ADD CONSTRAINT "ForeignSettlement_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForeignSettlement" ADD CONSTRAINT "ForeignSettlement_cashAccountId_fkey" FOREIGN KEY ("cashAccountId") REFERENCES "ChartOfAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForeignSettlement" ADD CONSTRAINT "ForeignSettlement_gainAccountId_fkey" FOREIGN KEY ("gainAccountId") REFERENCES "ChartOfAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForeignSettlement" ADD CONSTRAINT "ForeignSettlement_lossAccountId_fkey" FOREIGN KEY ("lossAccountId") REFERENCES "ChartOfAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForeignSettlement" ADD CONSTRAINT "ForeignSettlement_fxJournalId_fkey" FOREIGN KEY ("fxJournalId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForeignSettlementAllocation" ADD CONSTRAINT "ForeignSettlementAllocation_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "ForeignSettlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForeignSettlementAllocation" ADD CONSTRAINT "ForeignSettlementAllocation_originalJournalLineId_fkey" FOREIGN KEY ("originalJournalLineId") REFERENCES "JournalLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForeignSettlementAllocation" ADD CONSTRAINT "ForeignSettlementAllocation_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "Receipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Private recorded settlement evidence; no client/anonymous table access.
ALTER TABLE "ForeignSettlement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ForeignSettlementAllocation" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "ForeignSettlement", "ForeignSettlementAllocation" FROM PUBLIC;
DO $$ DECLARE role_name text; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN EXECUTE format('REVOKE ALL ON TABLE public."ForeignSettlement", public."ForeignSettlementAllocation" FROM %I',role_name); END IF;
 END LOOP;
END; $$;

ALTER TABLE "ForeignSettlement" ADD CONSTRAINT "ForeignSettlement_amounts" CHECK (
 currency IN ('SAR','AED','USD','GBP','QTR','INR') AND method IN ('CASH','BANK')
 AND roe ~ '^[0-9]{1,9}(\.[0-9]{1,8})?$' AND roe::numeric > 0
 AND "nativeAmount">0 AND "bookedPKR">0 AND "receivedPKR">0
 AND round("nativeAmount"*roe::numeric,2)="receivedPKR"
 AND "gainPKR">=0 AND "lossPKR">=0 AND ("gainPKR"=0 OR "lossPKR"=0)
 AND "receivedPKR"-"bookedPKR"="gainPKR"-"lossPKR"
 AND (("gainPKR">0 AND "gainAccountId" IS NOT NULL AND "lossAccountId" IS NULL) OR ("lossPKR">0 AND "lossAccountId" IS NOT NULL AND "gainAccountId" IS NULL) OR ("gainPKR"=0 AND "lossPKR"=0 AND "gainAccountId" IS NULL AND "lossAccountId" IS NULL))
 AND (("gainPKR"+"lossPKR">0)=("fxJournalId" IS NOT NULL))
 AND fingerprint ~ '^[a-f0-9]{64}$'
 AND jsonb_typeof(pricing)='object' AND coalesce(pricing->>'version','')='1');
ALTER TABLE "ForeignSettlementAllocation" ADD CONSTRAINT "ForeignSettlementAllocation_amounts" CHECK ("nativeAmount">0 AND "bookedPKR">0 AND "receivedPKR">=0 AND jsonb_typeof("originalQuotation")='object');

CREATE FUNCTION immutable_foreign_settlement() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'Recorded foreign settlement evidence is immutable'; END; $$;
REVOKE ALL ON FUNCTION immutable_foreign_settlement() FROM PUBLIC;
CREATE TRIGGER immutable_foreign_settlement BEFORE UPDATE OR DELETE ON "ForeignSettlement" FOR EACH ROW EXECUTE FUNCTION immutable_foreign_settlement();
CREATE TRIGGER immutable_foreign_settlement_allocation BEFORE UPDATE OR DELETE ON "ForeignSettlementAllocation" FOR EACH ROW EXECUTE FUNCTION immutable_foreign_settlement();

CREATE FUNCTION validate_foreign_settlement_allocation() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE h public."ForeignSettlement"%ROWTYPE; r public."Receipt"%ROWTYPE; original record; receipt_journal public."JournalEntry"%ROWTYPE; line_count integer;
BEGIN
 SELECT * INTO h FROM public."ForeignSettlement" WHERE id=NEW."settlementId";
 SELECT l.*,j.kind AS entry_kind,j.status AS entry_status,j."branchId" AS entry_branch,j."sourceId" AS entry_source,j.module AS entry_module,j.date AS entry_date INTO original FROM public."JournalLine" l JOIN public."JournalEntry" j ON j.id=l."journalId" WHERE l.id=NEW."originalJournalLineId";
 SELECT * INTO r FROM public."Receipt" WHERE id=NEW."receiptId";
 IF h.id IS NULL OR r.id IS NULL OR original.id IS NULL OR original.entry_kind<>'SALE' OR original.entry_status<>'POSTED' OR original.entry_branch IS DISTINCT FROM h."branchId" OR original."partyType" IS DISTINCT FROM 'customer' OR original."partyId" IS DISTINCT FROM h."customerId" OR original.credit<>0 OR original.debit<>NEW."bookedPKR" OR original.entry_date>h.date THEN RAISE EXCEPTION 'Foreign settlement original receivable is invalid'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public."ChartOfAccount" WHERE id=original."accountId" AND code='1300') OR original."foreignPricing" IS DISTINCT FROM NEW."originalQuotation" OR original."foreignPricing"->>'currency' IS DISTINCT FROM h.currency OR (original."foreignPricing"->>'amount')::numeric<>NEW."nativeAmount" OR (original."foreignPricing"->>'baseAmount')::numeric<>NEW."bookedPKR" THEN RAISE EXCEPTION 'Foreign settlement original quotation does not reconcile'; END IF;
 IF r.amount<NEW."bookedPKR" OR r."customerId" IS DISTINCT FROM h."customerId" OR r."branchId" IS DISTINCT FROM h."branchId" OR r.method<>h.method OR r.date<>h.date OR num_nonnulls(r."bookingId",r."ticketSaleId",r."hotelBookingId",r."transportBookingId",r."starBookingId",r."serviceInvoiceId")<>1 THEN RAISE EXCEPTION 'Foreign settlement receipt allocation is invalid'; END IF;
 IF (CASE original.entry_module WHEN 'umrah' THEN r."bookingId"=original.entry_source WHEN 'ticket' THEN r."ticketSaleId"=original.entry_source WHEN 'tickets' THEN r."ticketSaleId"=original.entry_source WHEN 'reservation' THEN r."hotelBookingId"=original.entry_source WHEN 'hotel' THEN r."hotelBookingId"=original.entry_source WHEN 'transport' THEN r."transportBookingId"=original.entry_source WHEN 'service' THEN r."serviceInvoiceId"=original.entry_source WHEN 'visa' THEN r."serviceInvoiceId"=original.entry_source ELSE false END) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'Foreign settlement receipt targets a different source'; END IF;
 SELECT * INTO receipt_journal FROM public."JournalEntry" WHERE id=r."journalId";
 IF receipt_journal.id IS NULL OR receipt_journal.kind<>'RECEIPT' OR receipt_journal.status<>'POSTED' OR receipt_journal."sourceId" IS DISTINCT FROM original.entry_source OR receipt_journal."branchId" IS DISTINCT FROM h."branchId" OR receipt_journal.date<>h.date THEN RAISE EXCEPTION 'Foreign settlement receipt journal is invalid'; END IF;
 IF EXISTS (SELECT 1 FROM public."ForeignSettlementAllocation" WHERE "receiptId"=r.id AND "settlementId"<>h.id) THEN RAISE EXCEPTION 'Receipt cannot belong to different settlements'; END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION validate_foreign_settlement_allocation() FROM PUBLIC;
CREATE TRIGGER validate_foreign_settlement_allocation BEFORE INSERT ON "ForeignSettlementAllocation" FOR EACH ROW EXECUTE FUNCTION validate_foreign_settlement_allocation();

CREATE FUNCTION validate_foreign_settlement_totals() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE settlement_id text; h public."ForeignSettlement"%ROWTYPE; totals record; j public."JournalEntry"%ROWTYPE; count_lines integer; receipt_group record;
BEGIN
 settlement_id:=CASE WHEN TG_TABLE_NAME='ForeignSettlement' THEN to_jsonb(NEW)->>'id' ELSE to_jsonb(NEW)->>'settlementId' END;
 SELECT * INTO h FROM public."ForeignSettlement" WHERE id=settlement_id;
 SELECT count(*) AS quantity,sum("nativeAmount") AS native,sum("bookedPKR") AS booked,sum("receivedPKR") AS received INTO totals FROM public."ForeignSettlementAllocation" WHERE "settlementId"=settlement_id;
 IF totals.quantity NOT BETWEEN 1 AND 100 OR totals.native IS DISTINCT FROM h."nativeAmount" OR totals.booked IS DISTINCT FROM h."bookedPKR" OR totals.received IS DISTINCT FROM h."receivedPKR" THEN RAISE EXCEPTION 'Foreign settlement totals do not reconcile'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public."ChartOfAccount" WHERE id=h."cashAccountId" AND code=CASE h.method WHEN 'CASH' THEN '1100' ELSE '1200' END AND type='ASSET' AND status='ACTIVE' AND "isPosting") THEN RAISE EXCEPTION 'Foreign settlement cash ledger is unavailable'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public."AuditLog" WHERE action='POST_FOREIGN_SETTLEMENT' AND entity='ForeignSettlement' AND "entityId"=h.id AND "userId"=h."createdById" AND "after"->>'fingerprint'=h.fingerprint) THEN RAISE EXCEPTION 'Foreign settlement audit evidence is missing'; END IF;
 IF (SELECT count(DISTINCT "receiptId") FROM public."ForeignSettlementAllocation" WHERE "settlementId"=settlement_id)>25 THEN RAISE EXCEPTION 'Too many settlement invoices'; END IF;
 FOR receipt_group IN SELECT r.id,r.amount,r."journalId",sum(a."bookedPKR") AS booked,count(*) AS quantity FROM public."ForeignSettlementAllocation" a JOIN public."Receipt" r ON r.id=a."receiptId" WHERE a."settlementId"=settlement_id GROUP BY r.id LOOP
  IF receipt_group.amount<>receipt_group.booked OR EXISTS (SELECT 1 FROM public."ForeignSettlementAllocation" WHERE "receiptId"=receipt_group.id AND "settlementId"<>settlement_id) THEN RAISE EXCEPTION 'Grouped receipt does not reconcile'; END IF;
  IF EXISTS (
   WITH expected AS (
    SELECT h."cashAccountId" AS account_id,a."bookedPKR" AS debit,0::numeric AS credit,NULL::text AS party_type,NULL::text AS party_id,a."originalQuotation" AS quotation FROM public."ForeignSettlementAllocation" a WHERE a."settlementId"=settlement_id AND a."receiptId"=receipt_group.id
    UNION ALL
    SELECT l."accountId",0::numeric,a."bookedPKR",'customer'::text,h."customerId",a."originalQuotation" FROM public."ForeignSettlementAllocation" a JOIN public."JournalLine" l ON l.id=a."originalJournalLineId" WHERE a."settlementId"=settlement_id AND a."receiptId"=receipt_group.id
   ), actual AS (
    SELECT "accountId",debit,credit,"partyType","partyId","foreignPricing" FROM public."JournalLine" WHERE "journalId"=receipt_group."journalId"
   ) SELECT 1 FROM ((SELECT * FROM expected EXCEPT ALL SELECT * FROM actual) UNION ALL (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected)) difference
  ) THEN RAISE EXCEPTION 'Grouped receipt nominal lines do not reconcile'; END IF;
 END LOOP;
 IF h."fxJournalId" IS NOT NULL THEN
  SELECT * INTO j FROM public."JournalEntry" WHERE id=h."fxJournalId";
  IF j.id IS NULL OR j.kind<>'FX_SETTLEMENT' OR j.module<>'foreign-settlement' OR j.status<>'POSTED' OR j."sourceId" IS DISTINCT FROM h.id OR j."branchId" IS DISTINCT FROM h."branchId" OR j.date<>h.date THEN RAISE EXCEPTION 'Foreign settlement FX journal is invalid'; END IF;
  SELECT count(*) INTO count_lines FROM public."JournalLine" WHERE "journalId"=j.id;
  IF count_lines<>2 THEN RAISE EXCEPTION 'Foreign settlement FX journal must have two legs'; END IF;
  IF h."gainPKR">0 THEN
   IF NOT EXISTS (SELECT 1 FROM public."ChartOfAccount" WHERE id=h."gainAccountId" AND type='REVENUE' AND status='ACTIVE' AND "isPosting") OR NOT EXISTS (SELECT 1 FROM public."JournalLine" WHERE "journalId"=j.id AND "accountId"=h."cashAccountId" AND debit=h."gainPKR" AND credit=0 AND "foreignPricing" IS NULL) OR NOT EXISTS (SELECT 1 FROM public."JournalLine" WHERE "journalId"=j.id AND "accountId"=h."gainAccountId" AND debit=0 AND credit=h."gainPKR" AND "foreignPricing" IS NULL) THEN RAISE EXCEPTION 'Foreign settlement gain legs do not reconcile'; END IF;
  ELSE
   IF NOT EXISTS (SELECT 1 FROM public."ChartOfAccount" WHERE id=h."lossAccountId" AND type='EXPENSE' AND status='ACTIVE' AND "isPosting") OR NOT EXISTS (SELECT 1 FROM public."JournalLine" WHERE "journalId"=j.id AND "accountId"=h."cashAccountId" AND debit=0 AND credit=h."lossPKR" AND "foreignPricing" IS NULL) OR NOT EXISTS (SELECT 1 FROM public."JournalLine" WHERE "journalId"=j.id AND "accountId"=h."lossAccountId" AND debit=h."lossPKR" AND credit=0 AND "foreignPricing" IS NULL) THEN RAISE EXCEPTION 'Foreign settlement loss legs do not reconcile'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION validate_foreign_settlement_totals() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER validate_foreign_settlement_header AFTER INSERT ON "ForeignSettlement" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_foreign_settlement_totals();
CREATE CONSTRAINT TRIGGER validate_foreign_settlement_totals AFTER INSERT ON "ForeignSettlementAllocation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_foreign_settlement_totals();

CREATE INDEX "Receipt_bookingId_idx" ON "Receipt"("bookingId");

CREATE FUNCTION protect_foreign_settlement_financial_history() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE tracked boolean; field_name text; fields text[];
BEGIN
 IF TG_OP='INSERT' THEN
  IF EXISTS (SELECT 1 FROM public."ForeignSettlementAllocation" a JOIN public."JournalLine" l ON l.id=a."originalJournalLineId" WHERE l."journalId"=NEW."journalId") OR EXISTS (SELECT 1 FROM public."ForeignSettlementAllocation" a JOIN public."Receipt" r ON r.id=a."receiptId" WHERE r."journalId"=NEW."journalId") OR EXISTS (SELECT 1 FROM public."ForeignSettlement" WHERE "fxJournalId"=NEW."journalId") THEN RAISE EXCEPTION 'Foreign settlement journal lines cannot be extended'; END IF;
  RETURN NEW;
 END IF;
 IF TG_TABLE_NAME='JournalLine' THEN
  SELECT EXISTS (SELECT 1 FROM public."ForeignSettlementAllocation" a JOIN public."JournalLine" original ON original.id=a."originalJournalLineId" WHERE original."journalId"=OLD."journalId") OR EXISTS (SELECT 1 FROM public."ForeignSettlementAllocation" a JOIN public."Receipt" r ON r.id=a."receiptId" WHERE r."journalId"=OLD."journalId") OR EXISTS (SELECT 1 FROM public."ForeignSettlement" WHERE "fxJournalId"=OLD."journalId") INTO tracked;
  fields:=ARRAY['id','journalId','accountId','debit','credit','partyType','partyId','foreignPricing'];
 ELSIF TG_TABLE_NAME='JournalEntry' THEN
  SELECT EXISTS (SELECT 1 FROM public."ForeignSettlementAllocation" a JOIN public."JournalLine" l ON l.id=a."originalJournalLineId" WHERE l."journalId"=OLD.id) OR EXISTS (SELECT 1 FROM public."ForeignSettlementAllocation" a JOIN public."Receipt" r ON r.id=a."receiptId" WHERE r."journalId"=OLD.id) OR EXISTS (SELECT 1 FROM public."ForeignSettlement" WHERE "fxJournalId"=OLD.id) INTO tracked;
  fields:=ARRAY['id','date','branchId','sourceId','module','kind','status','reversedOfId'];
 ELSE
  SELECT EXISTS (SELECT 1 FROM public."ForeignSettlementAllocation" WHERE "receiptId"=OLD.id) INTO tracked;
  fields:=ARRAY['id','amount','customerId','branchId','date','method','journalId','bookingId','ticketSaleId','hotelBookingId','transportBookingId','serviceInvoiceId','starBookingId','batchId','submissionFingerprint'];
 END IF;
 IF tracked THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Foreign settlement financial history cannot be removed'; END IF;
  FOREACH field_name IN ARRAY fields LOOP
   IF to_jsonb(OLD)->field_name IS DISTINCT FROM to_jsonb(NEW)->field_name THEN RAISE EXCEPTION 'Foreign settlement financial history is immutable'; END IF;
  END LOOP;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION protect_foreign_settlement_financial_history() FROM PUBLIC;
CREATE TRIGGER protect_foreign_settlement_line BEFORE INSERT OR UPDATE OR DELETE ON "JournalLine" FOR EACH ROW EXECUTE FUNCTION protect_foreign_settlement_financial_history();
CREATE TRIGGER protect_foreign_settlement_journal BEFORE UPDATE OR DELETE ON "JournalEntry" FOR EACH ROW EXECUTE FUNCTION protect_foreign_settlement_financial_history();
CREATE TRIGGER protect_foreign_settlement_receipt BEFORE UPDATE OR DELETE ON "Receipt" FOR EACH ROW EXECUTE FUNCTION protect_foreign_settlement_financial_history();

CREATE FUNCTION protect_foreign_settled_source() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE tracked boolean; field_name text;
BEGIN
 EXECUTE format('SELECT EXISTS (SELECT 1 FROM public."Receipt" r JOIN public."ForeignSettlementAllocation" a ON a."receiptId"=r.id WHERE r.%I=$1)',TG_ARGV[0]) INTO tracked USING OLD.id;
 IF tracked THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Foreign-settled invoice history cannot be deleted'; END IF;
  FOREACH field_name IN ARRAY ARRAY['id','customerId','branchId','supplierId','net','cost','profit','sellingPrice','fare','tax','discount','commission','foreignPricing','invoiceForeignPricing','packageComponents','currency','exchangeRate'] LOOP
   IF to_jsonb(OLD)->field_name IS DISTINCT FROM to_jsonb(NEW)->field_name THEN RAISE EXCEPTION 'Foreign-settled invoice pricing is immutable'; END IF;
  END LOOP;
  IF (to_jsonb(NEW)->>'status' IS DISTINCT FROM to_jsonb(OLD)->>'status' AND coalesce(to_jsonb(NEW)->>'status','') ~* 'CANCEL|REFUND|REISSU|VOID') OR (to_jsonb(NEW)->'cancelledAt' IS DISTINCT FROM to_jsonb(OLD)->'cancelledAt' AND to_jsonb(NEW)->>'cancelledAt' IS NOT NULL) THEN RAISE EXCEPTION 'Foreign-settled invoice requires a reviewed currency refund workflow'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION protect_foreign_settled_source() FROM PUBLIC;
CREATE TRIGGER protect_foreign_settled_source BEFORE UPDATE OR DELETE ON "UmrahBooking" FOR EACH ROW EXECUTE FUNCTION protect_foreign_settled_source('bookingId');
CREATE TRIGGER protect_foreign_settled_source BEFORE UPDATE OR DELETE ON "TicketSale" FOR EACH ROW EXECUTE FUNCTION protect_foreign_settled_source('ticketSaleId');
CREATE TRIGGER protect_foreign_settled_source BEFORE UPDATE OR DELETE ON "HotelBooking" FOR EACH ROW EXECUTE FUNCTION protect_foreign_settled_source('hotelBookingId');
CREATE TRIGGER protect_foreign_settled_source BEFORE UPDATE OR DELETE ON "TransportBooking" FOR EACH ROW EXECUTE FUNCTION protect_foreign_settled_source('transportBookingId');
CREATE TRIGGER protect_foreign_settled_source BEFORE UPDATE OR DELETE ON "ServiceInvoice" FOR EACH ROW EXECUTE FUNCTION protect_foreign_settled_source('serviceInvoiceId');
CREATE INDEX "Receipt_journalId_idx" ON "Receipt"("journalId");
