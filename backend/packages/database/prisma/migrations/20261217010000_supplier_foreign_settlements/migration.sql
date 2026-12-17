BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='60s';
CREATE TABLE "SupplierForeignSettlement" (
 "id" TEXT PRIMARY KEY,"settlementNumber" TEXT NOT NULL,"fingerprint" VARCHAR(64) NOT NULL,
 "createdById" TEXT NOT NULL,"supplierId" TEXT NOT NULL,"branchId" TEXT NOT NULL,"paymentId" TEXT NOT NULL,
 "cashAccountId" TEXT NOT NULL,"differenceAccountId" TEXT,"date" TIMESTAMP(3) NOT NULL,
 "currency" TEXT NOT NULL,"roe" VARCHAR(18) NOT NULL,"nativeAmount" DECIMAL(18,2) NOT NULL,
 "bookedPKR" DECIMAL(18,2) NOT NULL,"paidPKR" DECIMAL(18,2) NOT NULL,"gainPKR" DECIMAL(18,2) NOT NULL,
 "lossPKR" DECIMAL(18,2) NOT NULL,"pricing" JSONB NOT NULL,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "SupplierForeignSettlement_createdById_fkey" FOREIGN KEY("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "SupplierForeignSettlement_supplierId_fkey" FOREIGN KEY("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "SupplierForeignSettlement_branchId_fkey" FOREIGN KEY("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "SupplierForeignSettlement_paymentId_fkey" FOREIGN KEY("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "SupplierForeignSettlement_cashAccountId_fkey" FOREIGN KEY("cashAccountId") REFERENCES "ChartOfAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "SupplierForeignSettlement_differenceAccountId_fkey" FOREIGN KEY("differenceAccountId") REFERENCES "ChartOfAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "SupplierForeignSettlement_positive" CHECK("nativeAmount">0 AND "bookedPKR">0 AND "paidPKR">0 AND "gainPKR">=0 AND "lossPKR">=0 AND ("gainPKR"=0 OR "lossPKR"=0) AND "bookedPKR"-"paidPKR"="gainPKR"-"lossPKR" AND "currency"<>'PKR' AND "roe" ~ '^\d{1,9}(\.\d{1,8})?$' AND "roe"::numeric>0 AND round("nativeAmount"*"roe"::numeric,2)="paidPKR")
);
CREATE UNIQUE INDEX "SupplierForeignSettlement_settlementNumber_key" ON "SupplierForeignSettlement"("settlementNumber");
CREATE UNIQUE INDEX "SupplierForeignSettlement_paymentId_key" ON "SupplierForeignSettlement"("paymentId");
CREATE INDEX "SupplierForeignSettlement_supplierId_branchId_date_idx" ON "SupplierForeignSettlement"("supplierId","branchId","date");
CREATE TABLE "SupplierForeignAllocation" (
 "id" TEXT PRIMARY KEY,"settlementId" TEXT NOT NULL,"originalJournalLineId" TEXT NOT NULL,
 "originalQuotation" JSONB NOT NULL,"nativeAmount" DECIMAL(18,2) NOT NULL,"bookedPKR" DECIMAL(18,2) NOT NULL,"paidPKR" DECIMAL(18,2) NOT NULL,
 CONSTRAINT "SupplierForeignAllocation_settlementId_fkey" FOREIGN KEY("settlementId") REFERENCES "SupplierForeignSettlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "SupplierForeignAllocation_originalJournalLineId_fkey" FOREIGN KEY("originalJournalLineId") REFERENCES "JournalLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "SupplierForeignAllocation_positive" CHECK("nativeAmount">0 AND "bookedPKR">0 AND "paidPKR">=0)
);
CREATE UNIQUE INDEX "SupplierForeignAllocation_originalJournalLineId_key" ON "SupplierForeignAllocation"("originalJournalLineId");
CREATE INDEX "SupplierForeignAllocation_settlementId_idx" ON "SupplierForeignAllocation"("settlementId");
ALTER TABLE "SupplierForeignSettlement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SupplierForeignAllocation" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SupplierForeignSettlement","SupplierForeignAllocation" FROM PUBLIC;
DO $$ DECLARE r text;BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON "SupplierForeignSettlement","SupplierForeignAllocation" FROM %I',r);END IF;END LOOP;END $$;

CREATE FUNCTION supplier_foreign_evidence_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE s "SupplierForeignSettlement"%ROWTYPE;p "Payment"%ROWTYPE;j "JournalEntry"%ROWTYPE;v_id text;v_count integer;
BEGIN
 v_id:=CASE WHEN TG_TABLE_NAME='SupplierForeignSettlement' THEN to_jsonb(NEW)->>'id' ELSE to_jsonb(NEW)->>'settlementId' END;
 SELECT * INTO STRICT s FROM "SupplierForeignSettlement" WHERE id=v_id;
 SELECT * INTO STRICT p FROM "Payment" WHERE id=s."paymentId";
 SELECT * INTO STRICT j FROM "JournalEntry" WHERE id=p."journalId";
 SELECT count(*) INTO v_count FROM "SupplierForeignAllocation" WHERE "settlementId"=s.id;
 IF v_count<1 OR v_count>100 OR v_count<>jsonb_array_length(s.pricing->'sources') OR v_count<>jsonb_array_length(s.pricing->'calculation'->'allocations')
 OR p."supplierId" IS DISTINCT FROM s."supplierId" OR p."branchId" IS DISTINCT FROM s."branchId" OR p.date<>s.date OR p.amount<>s."paidPKR" OR p.method NOT IN('CASH','BANK')
 OR j.module<>'supplier-foreign-settlement' OR j.kind<>'PAYMENT' OR j.status::text<>'POSTED' OR j."sourceId"<>s.id OR j."branchId" IS DISTINCT FROM s."branchId" OR j.date<>s.date
 OR NOT EXISTS(SELECT 1 FROM "ChartOfAccount" a WHERE a.id=s."cashAccountId" AND a.code=CASE WHEN p.method='CASH' THEN '1100' ELSE '1200' END AND a.type::text='ASSET')
 OR ((s."gainPKR"+s."lossPKR">0) IS DISTINCT FROM (s."differenceAccountId" IS NOT NULL))
 OR (s."differenceAccountId" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "ChartOfAccount" a WHERE a.id=s."differenceAccountId" AND a.type::text=CASE WHEN s."gainPKR">0 THEN 'REVENUE' ELSE 'EXPENSE' END))
 OR NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a.entity='SupplierForeignSettlement' AND a."entityId"=s.id AND a.action='POST_SUPPLIER_FOREIGN_SETTLEMENT' AND a."userId"=s."createdById" AND a.after->>'fingerprint'=s.fingerprint)
 THEN RAISE EXCEPTION 'Invalid supplier settlement header evidence';END IF;
 IF EXISTS(SELECT 1 FROM "SupplierForeignAllocation" a JOIN "JournalLine" l ON l.id=a."originalJournalLineId" JOIN "JournalEntry" o ON o.id=l."journalId" JOIN "ChartOfAccount" c ON c.id=l."accountId" WHERE a."settlementId"=s.id AND
 (c.code<>'2100' OR c.type::text<>'LIABILITY' OR l."partyType" IS DISTINCT FROM 'supplier' OR l."partyId" IS DISTINCT FROM s."supplierId" OR l.debit<>0 OR l.credit<>a."bookedPKR" OR o.kind<>'COST' OR o.status::text<>'POSTED' OR o."branchId" IS DISTINCT FROM s."branchId" OR o.date>s.date
 OR a."originalQuotation" IS DISTINCT FROM l."foreignPricing" OR (a."originalQuotation"->>'currency') IS DISTINCT FROM s.currency OR (a."originalQuotation"->>'amount')::numeric<>a."nativeAmount" OR (a."originalQuotation"->>'baseAmount')::numeric<>a."bookedPKR"
 OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s.pricing->'sources') r WHERE r->>'lineId'=l.id AND r->>'sourceId'=o."sourceId" AND length(r->>'reference') BETWEEN 1 AND 200)))
 OR (SELECT sum("nativeAmount") FROM "SupplierForeignAllocation" WHERE "settlementId"=s.id)<>s."nativeAmount"
 OR (SELECT sum("bookedPKR") FROM "SupplierForeignAllocation" WHERE "settlementId"=s.id)<>s."bookedPKR"
 OR (SELECT sum("paidPKR") FROM "SupplierForeignAllocation" WHERE "settlementId"=s.id)<>s."paidPKR"
 THEN RAISE EXCEPTION 'Invalid original supplier allocation';END IF;
 IF EXISTS(SELECT 1 FROM(SELECT a."paidPKR",round(sum(a."nativeAmount") OVER(ORDER BY a."originalJournalLineId")*s.roe::numeric,2)-round((sum(a."nativeAmount") OVER(ORDER BY a."originalJournalLineId")-a."nativeAmount")*s.roe::numeric,2) expected FROM "SupplierForeignAllocation" a WHERE a."settlementId"=s.id)x WHERE x."paidPKR"<>x.expected) THEN RAISE EXCEPTION 'Invalid supplier cash allocation';END IF;
 -- Exact multiset comparison retains repeated identical original native quotes.
 IF EXISTS(WITH expected AS(
 SELECT l."accountId",a."bookedPKR" debit,0::numeric credit,'supplier'::text "partyType",s."supplierId" "partyId",a."originalQuotation" "foreignPricing" FROM "SupplierForeignAllocation" a JOIN "JournalLine" l ON l.id=a."originalJournalLineId" WHERE a."settlementId"=s.id
 UNION ALL SELECT s."cashAccountId",0,s."paidPKR",NULL,NULL,NULL
 UNION ALL SELECT s."differenceAccountId",s."lossPKR",s."gainPKR",NULL,NULL,NULL WHERE s."gainPKR"+s."lossPKR">0
 ),actual AS(SELECT "accountId",debit,credit,"partyType","partyId","foreignPricing" FROM "JournalLine" WHERE "journalId"=j.id)
 SELECT * FROM ((SELECT * FROM expected EXCEPT ALL SELECT * FROM actual) UNION ALL (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected)) difference)
 THEN RAISE EXCEPTION 'Invalid supplier settlement journal';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION supplier_foreign_evidence_guard() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER supplier_foreign_header_evidence AFTER INSERT ON "SupplierForeignSettlement" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_foreign_evidence_guard();
CREATE CONSTRAINT TRIGGER supplier_foreign_allocation_evidence AFTER INSERT ON "SupplierForeignAllocation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_foreign_evidence_guard();

CREATE FUNCTION supplier_foreign_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE data jsonb;v_id text;BEGIN
 data:=CASE WHEN TG_OP='INSERT' THEN to_jsonb(NEW) ELSE to_jsonb(OLD) END;v_id:=data->>'id';
 IF TG_TABLE_NAME IN('SupplierForeignSettlement','SupplierForeignAllocation') THEN RAISE EXCEPTION 'Supplier settlement evidence is immutable';END IF;
 IF TG_TABLE_NAME='Payment' AND EXISTS(SELECT 1 FROM "SupplierForeignSettlement" WHERE "paymentId"=v_id) THEN RAISE EXCEPTION 'Supplier settlement payment is immutable';END IF;
 IF TG_TABLE_NAME='JournalEntry' AND EXISTS(SELECT 1 FROM "SupplierForeignAllocation" a JOIN "JournalLine" l ON l.id=a."originalJournalLineId" WHERE l."journalId"=v_id UNION ALL SELECT 1 FROM "SupplierForeignSettlement" s JOIN "Payment" p ON p.id=s."paymentId" WHERE p."journalId"=v_id) THEN RAISE EXCEPTION 'Supplier settlement journals are immutable';END IF;
 IF TG_TABLE_NAME='JournalLine' AND (EXISTS(SELECT 1 FROM "SupplierForeignAllocation" WHERE "originalJournalLineId"=v_id) OR EXISTS(SELECT 1 FROM "SupplierForeignAllocation" a JOIN "JournalLine" l ON l.id=a."originalJournalLineId" WHERE l."journalId"=data->>'journalId' UNION ALL SELECT 1 FROM "SupplierForeignSettlement" s JOIN "Payment" p ON p.id=s."paymentId" WHERE p."journalId"=data->>'journalId')) THEN RAISE EXCEPTION 'Supplier settlement journal lines are immutable';END IF;
 IF TG_OP='UPDATE' THEN RETURN NEW;ELSIF TG_OP='INSERT' THEN RETURN NEW;ELSE RETURN OLD;END IF;
END $$;
REVOKE ALL ON FUNCTION supplier_foreign_immutable() FROM PUBLIC;
CREATE TRIGGER supplier_foreign_header_immutable BEFORE UPDATE OR DELETE ON "SupplierForeignSettlement" FOR EACH ROW EXECUTE FUNCTION supplier_foreign_immutable();
CREATE TRIGGER supplier_foreign_allocation_immutable BEFORE UPDATE OR DELETE ON "SupplierForeignAllocation" FOR EACH ROW EXECUTE FUNCTION supplier_foreign_immutable();
CREATE TRIGGER supplier_foreign_payment_immutable BEFORE UPDATE OR DELETE ON "Payment" FOR EACH ROW EXECUTE FUNCTION supplier_foreign_immutable();
CREATE TRIGGER supplier_foreign_journal_immutable BEFORE UPDATE OR DELETE ON "JournalEntry" FOR EACH ROW EXECUTE FUNCTION supplier_foreign_immutable();
CREATE FUNCTION supplier_foreign_line_target_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM "SupplierForeignAllocation" a JOIN "JournalLine" l ON l.id=a."originalJournalLineId" WHERE l."journalId"=NEW."journalId" UNION ALL SELECT 1 FROM "SupplierForeignSettlement" s JOIN "Payment" p ON p.id=s."paymentId" WHERE p."journalId"=NEW."journalId") THEN RAISE EXCEPTION 'Cannot append or move lines into supplier settlement journals';END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION supplier_foreign_line_target_guard() FROM PUBLIC;
CREATE TRIGGER supplier_foreign_line_target_immutable BEFORE UPDATE ON "JournalLine" FOR EACH ROW EXECUTE FUNCTION supplier_foreign_line_target_guard();
CREATE TRIGGER supplier_foreign_line_immutable BEFORE INSERT OR UPDATE OR DELETE ON "JournalLine" FOR EACH ROW EXECUTE FUNCTION supplier_foreign_immutable();

CREATE FUNCTION supplier_foreign_source_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE data jsonb;modules text[];BEGIN
 modules:=CASE TG_TABLE_NAME WHEN 'TicketSale' THEN ARRAY['ticket','tickets'] WHEN 'UmrahBooking' THEN ARRAY['umrah'] WHEN 'HotelBooking' THEN ARRAY['reservation','hotel'] WHEN 'TransportBooking' THEN ARRAY['transport'] ELSE ARRAY['service','visa'] END;
 IF EXISTS(SELECT 1 FROM "SupplierForeignAllocation" a JOIN "JournalLine" l ON l.id=a."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=ANY(modules) AND j."sourceId"=OLD.id) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Supplier-settled source cannot be deleted';END IF;
  data:=to_jsonb(OLD);
  IF EXISTS(SELECT 1 FROM jsonb_each(data) e WHERE e.key=ANY(ARRAY['branchId','supplierId','customerId','cost','net','fare','tax','discount','sellingPrice','foreignPricing','ticketPricing','packageComponents','invoiceForeignPricing','status','cancelledAt','deletedAt','invoiceId']) AND e.value IS DISTINCT FROM to_jsonb(NEW)->e.key) THEN RAISE EXCEPTION 'Supplier-settled commercial evidence is immutable';END IF;
 END IF;IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION supplier_foreign_source_guard() FROM PUBLIC;
DO $$ DECLARE t text;BEGIN FOREACH t IN ARRAY ARRAY['TicketSale','UmrahBooking','HotelBooking','TransportBooking','ServiceInvoice'] LOOP EXECUTE format('CREATE TRIGGER supplier_foreign_source_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION supplier_foreign_source_guard()',t);END LOOP;END $$;
CREATE FUNCTION supplier_foreign_invoice_line_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE old_id text;new_id text;BEGIN
 IF TG_OP<>'INSERT' THEN old_id:=OLD."invoiceId";END IF;IF TG_OP<>'DELETE' THEN new_id:=NEW."invoiceId";END IF;
 IF EXISTS(SELECT 1 FROM "SupplierForeignAllocation" a JOIN "JournalLine" l ON l.id=a."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module IN('service','visa') AND j."sourceId" IN(old_id,new_id)) THEN RAISE EXCEPTION 'Supplier-settled invoice lines are immutable';END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION supplier_foreign_invoice_line_guard() FROM PUBLIC;
CREATE TRIGGER supplier_foreign_invoice_line_immutable BEFORE INSERT OR UPDATE OR DELETE ON "ServiceInvoiceLine" FOR EACH ROW EXECUTE FUNCTION supplier_foreign_invoice_line_guard();
CREATE FUNCTION supplier_foreign_new_journal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN IF NEW.kind<>'RECEIPT' AND EXISTS(SELECT 1 FROM "SupplierForeignAllocation" a JOIN "JournalLine" l ON l.id=a."originalJournalLineId" JOIN "JournalEntry" j ON j.id=l."journalId" WHERE j.module=NEW.module AND j."sourceId"=NEW."sourceId") THEN RAISE EXCEPTION 'Supplier-settled source requires reviewed currency reversal';END IF;RETURN NEW;END $$;
REVOKE ALL ON FUNCTION supplier_foreign_new_journal_guard() FROM PUBLIC;
CREATE TRIGGER supplier_foreign_new_journal_immutable BEFORE INSERT ON "JournalEntry" FOR EACH ROW EXECUTE FUNCTION supplier_foreign_new_journal_guard();
DO $$ DECLARE r text;f text;BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN FOREACH f IN ARRAY ARRAY['supplier_foreign_evidence_guard','supplier_foreign_immutable','supplier_foreign_line_target_guard','supplier_foreign_source_guard','supplier_foreign_invoice_line_guard','supplier_foreign_new_journal_guard'] LOOP EXECUTE format('REVOKE ALL ON FUNCTION public.%I() FROM %I',f,r);END LOOP;END IF;END LOOP;END $$;
COMMIT;
