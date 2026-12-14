BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';
-- CreateTable
CREATE TABLE "PackageComponentLink" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "componentIndex" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "ticketSaleId" TEXT,
    "hotelBookingId" TEXT,
    "transportBookingId" TEXT,
    "componentHash" VARCHAR(64) NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PackageComponentLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PackageComponentLink_ticketSaleId_key" ON "PackageComponentLink"("ticketSaleId");

-- CreateIndex
CREATE UNIQUE INDEX "PackageComponentLink_hotelBookingId_key" ON "PackageComponentLink"("hotelBookingId");

-- CreateIndex
CREATE UNIQUE INDEX "PackageComponentLink_transportBookingId_key" ON "PackageComponentLink"("transportBookingId");

-- CreateIndex
CREATE UNIQUE INDEX "PackageComponentLink_bookingId_componentIndex_key" ON "PackageComponentLink"("bookingId", "componentIndex");

-- AddForeignKey
ALTER TABLE "PackageComponentLink" ADD CONSTRAINT "PackageComponentLink_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "UmrahBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackageComponentLink" ADD CONSTRAINT "PackageComponentLink_ticketSaleId_fkey" FOREIGN KEY ("ticketSaleId") REFERENCES "TicketSale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackageComponentLink" ADD CONSTRAINT "PackageComponentLink_hotelBookingId_fkey" FOREIGN KEY ("hotelBookingId") REFERENCES "HotelBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackageComponentLink" ADD CONSTRAINT "PackageComponentLink_transportBookingId_fkey" FOREIGN KEY ("transportBookingId") REFERENCES "TransportBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackageComponentLink" ADD CONSTRAINT "PackageComponentLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Fold into migration.sql before publication; this file is not itself a Prisma migration.
ALTER TABLE "PackageComponentLink" ADD CONSTRAINT "PackageComponentLink_target" CHECK (
 "componentIndex" BETWEEN 0 AND 99 AND
 (("kind" = 'TICKET' AND "ticketSaleId" IS NOT NULL AND "hotelBookingId" IS NULL AND "transportBookingId" IS NULL)
 OR ("kind" = 'HOTEL' AND "ticketSaleId" IS NULL AND "hotelBookingId" IS NOT NULL AND "transportBookingId" IS NULL)
 OR ("kind" = 'TRANSPORT' AND "ticketSaleId" IS NULL AND "hotelBookingId" IS NULL AND "transportBookingId" IS NOT NULL))
 AND "componentHash" ~ '^[0-9a-f]{64}$' AND "requestHash" ~ '^[0-9a-f]{64}$'
);
CREATE FUNCTION public.package_link_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE parent_row public."UmrahBooking"; source_row jsonb; component jsonb; source_table text; source_id text; amount_field text; source_column text;
BEGIN
 IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Package component links are immutable'; END IF;
 SELECT * INTO parent_row FROM public."UmrahBooking" WHERE id=NEW."bookingId" FOR UPDATE;
 component := parent_row."packageComponents"->'components'->NEW."componentIndex";
 IF parent_row.id IS NULL OR parent_row."packageSubmissionHash" IS NULL OR parent_row.status::text='CANCELLED' OR component IS NULL OR component->>'kind' <> NEW.kind THEN RAISE EXCEPTION 'Package component unavailable'; END IF;
 source_table := CASE NEW.kind WHEN 'TICKET' THEN 'TicketSale' WHEN 'HOTEL' THEN 'HotelBooking' WHEN 'TRANSPORT' THEN 'TransportBooking' END;
 source_column := CASE NEW.kind WHEN 'TICKET' THEN 'ticketSaleId' WHEN 'HOTEL' THEN 'hotelBookingId' WHEN 'TRANSPORT' THEN 'transportBookingId' END;
 source_id := coalesce(NEW."ticketSaleId",NEW."hotelBookingId",NEW."transportBookingId");
 IF source_table IS NULL THEN RAISE EXCEPTION 'Unsupported operational booking'; END IF;
 EXECUTE format('SELECT to_jsonb(s) FROM public.%I s WHERE id=$1 FOR UPDATE',source_table) INTO source_row USING source_id;
 IF source_row IS NULL OR source_row->>'branchId' IS DISTINCT FROM parent_row."branchId" OR source_row->>'customerId' IS DISTINCT FROM parent_row."customerId"
 OR ((component->>'cost')::numeric > 0 AND source_row->>'supplierId' IS DISTINCT FROM component->>'supplierId')
 OR coalesce(source_row->>'currency','PKR') <> 'PKR' OR coalesce((source_row->>'exchangeRate')::numeric,1) <> 1
 OR source_row->'foreignPricing' IS NOT NULL AND source_row->'foreignPricing' <> 'null'::jsonb
 OR coalesce(source_row->>'paymentStatus','UNPAID') <> 'UNPAID'
 OR source_row->>'status' ~* 'CANCEL|REFUND|REISSU|VOID|COMPLET|CHECKED_OUT'
 THEN RAISE EXCEPTION 'Operational booking must be unpriced and match package ownership'; END IF;
 FOREACH amount_field IN ARRAY ARRAY['fare','tax','commission','discount','net','cost','profit','paidAmount','sellingPrice','paid','balance'] LOOP
  IF coalesce((source_row->>amount_field)::numeric,0) <> 0 THEN RAISE EXCEPTION 'Operational booking already priced'; END IF;
 END LOOP;
 IF EXISTS (SELECT 1 FROM public."Receipt" r WHERE to_jsonb(r)->>source_column=source_id)
 OR EXISTS (SELECT 1 FROM public."JournalEntry" j WHERE j."sourceId"=source_id AND j.module IN (CASE NEW.kind WHEN 'TICKET' THEN 'ticket' WHEN 'HOTEL' THEN 'reservation' ELSE 'transport' END,CASE NEW.kind WHEN 'TICKET' THEN 'tickets' WHEN 'HOTEL' THEN 'hotel' ELSE 'transport' END)) THEN RAISE EXCEPTION 'Operational booking has separate financial history'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER package_link_guard BEFORE INSERT OR UPDATE OR DELETE ON public."PackageComponentLink" FOR EACH ROW EXECUTE FUNCTION public.package_link_guard();

CREATE FUNCTION public.package_child_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE linked boolean; field_name text;
BEGIN
 SELECT EXISTS(SELECT 1 FROM public."PackageComponentLink" l WHERE
  (TG_TABLE_NAME='TicketSale' AND l."ticketSaleId"=OLD.id) OR (TG_TABLE_NAME='HotelBooking' AND l."hotelBookingId"=OLD.id) OR (TG_TABLE_NAME='TransportBooking' AND l."transportBookingId"=OLD.id)) INTO linked;
 IF NOT linked THEN IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF; END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Package operational booking cannot be deleted'; END IF;
 FOREACH field_name IN ARRAY ARRAY['id','branchId','customerId','supplierId','fare','tax','commission','discount','net','cost','profit','paidAmount','sellingPrice','paid','balance','currency','exchangeRate','foreignPricing','paymentStatus','umrahBookingId'] LOOP
  IF to_jsonb(NEW)->field_name IS DISTINCT FROM to_jsonb(OLD)->field_name THEN RAISE EXCEPTION 'Package owns this booking financial record'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER package_child_guard BEFORE UPDATE OR DELETE ON public."TicketSale" FOR EACH ROW EXECUTE FUNCTION public.package_child_guard();
CREATE TRIGGER package_child_guard BEFORE UPDATE OR DELETE ON public."HotelBooking" FOR EACH ROW EXECUTE FUNCTION public.package_child_guard();
CREATE TRIGGER package_child_guard BEFORE UPDATE OR DELETE ON public."TransportBooking" FOR EACH ROW EXECUTE FUNCTION public.package_child_guard();

CREATE FUNCTION public.package_child_journal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE source_table text; linked boolean;
BEGIN
 source_table := CASE WHEN NEW.module IN ('ticket','tickets') THEN 'TicketSale' WHEN NEW.module IN ('hotel','reservation') THEN 'HotelBooking' WHEN NEW.module='transport' THEN 'TransportBooking' END;
 IF source_table IS NULL OR NEW."sourceId" IS NULL THEN RETURN NEW; END IF;
 EXECUTE format('SELECT id FROM public.%I WHERE id=$1 FOR UPDATE',source_table) USING NEW."sourceId";
 SELECT EXISTS(SELECT 1 FROM public."PackageComponentLink" l WHERE
  (source_table='TicketSale' AND l."ticketSaleId"=NEW."sourceId") OR (source_table='HotelBooking' AND l."hotelBookingId"=NEW."sourceId") OR (source_table='TransportBooking' AND l."transportBookingId"=NEW."sourceId")) INTO linked;
 IF linked THEN RAISE EXCEPTION 'Post prices and receipts against the owning package'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER package_child_journal_guard BEFORE INSERT OR UPDATE OF module,"sourceId" ON public."JournalEntry" FOR EACH ROW EXECUTE FUNCTION public.package_child_journal_guard();
ALTER TABLE public."PackageComponentLink" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."PackageComponentLink" FROM PUBLIC;
REVOKE ALL ON FUNCTION public.package_link_guard(),public.package_child_guard(),public.package_child_journal_guard() FROM PUBLIC;
DO $$ DECLARE role_name text; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON TABLE public."PackageComponentLink" FROM %I',role_name);
   EXECUTE format('REVOKE ALL ON FUNCTION public.package_link_guard(),public.package_child_guard(),public.package_child_journal_guard() FROM %I',role_name);
  END IF;
 END LOOP;
END $$;
CREATE FUNCTION public.package_parent_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE field_name text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public."PackageComponentLink" WHERE "bookingId"=OLD.id) THEN IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF; END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Package with linked operational bookings cannot be deleted'; END IF;
 FOREACH field_name IN ARRAY ARRAY['id','branchId','customerId','net','cost','sellingPrice','discount','tax','packageComponents','packageSubmissionHash'] LOOP
  IF to_jsonb(NEW)->field_name IS DISTINCT FROM to_jsonb(OLD)->field_name THEN RAISE EXCEPTION 'Linked package financial snapshot is immutable'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER package_parent_guard BEFORE UPDATE OR DELETE ON public."UmrahBooking" FOR EACH ROW EXECUTE FUNCTION public.package_parent_guard();
REVOKE ALL ON FUNCTION public.package_parent_guard() FROM PUBLIC;
DO $$ DECLARE role_name text; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN EXECUTE format('REVOKE ALL ON FUNCTION public.package_parent_guard() FROM %I',role_name); END IF;
 END LOOP;
END $$;
COMMIT;
