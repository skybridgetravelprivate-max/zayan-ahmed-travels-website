ALTER TABLE "HotelBooking" ADD COLUMN "invoiceForeignPricing" JSONB;

ALTER TABLE "HotelBooking" ADD CONSTRAINT "HotelBooking_invoice_quotation_shape" CHECK (
 "invoiceForeignPricing" IS NULL OR COALESCE(
 jsonb_typeof("invoiceForeignPricing")='object'
 AND "invoiceForeignPricing"->>'version'='1'
 AND "invoiceForeignPricing"->>'branchId'="branchId"
 AND "invoiceForeignPricing"->>'customerId'="customerId"
 AND ("invoiceForeignPricing"->>'cost')::numeric="cost"
 AND ("invoiceForeignPricing"->>'net')::numeric="net"
 AND jsonb_typeof("invoiceForeignPricing"->'rows')='array'
 AND jsonb_array_length("invoiceForeignPricing"->'rows') BETWEEN 1 AND 20, false));

CREATE FUNCTION protect_hotel_invoice_quotation() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE field_name text;
BEGIN
 IF TG_OP='DELETE' THEN
   IF OLD."invoiceForeignPricing" IS NOT NULL THEN RAISE EXCEPTION 'Quoted hotel invoice history cannot be deleted'; END IF;
   RETURN OLD;
 END IF;
 IF OLD."invoiceForeignPricing" IS NOT NULL OR NEW."invoiceForeignPricing" IS NOT NULL THEN
   FOREACH field_name IN ARRAY ARRAY['invoiceForeignPricing','customerId','branchId','supplierId','passengerId','agentId','cost','net','sellingPrice','discount','tax','commission'] LOOP
     IF to_jsonb(OLD)->field_name IS DISTINCT FROM to_jsonb(NEW)->field_name THEN RAISE EXCEPTION 'Quoted hotel invoice pricing and parties are immutable'; END IF;
   END LOOP;
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION protect_hotel_invoice_quotation() FROM PUBLIC;
CREATE TRIGGER protect_hotel_invoice_quotation BEFORE UPDATE OR DELETE ON "HotelBooking" FOR EACH ROW EXECUTE FUNCTION protect_hotel_invoice_quotation();

CREATE FUNCTION prevent_quoted_hotel_package_link() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.kind='HOTEL' AND EXISTS (SELECT 1 FROM public."HotelBooking" WHERE id=NEW."hotelBookingId" AND "invoiceForeignPricing" IS NOT NULL) THEN RAISE EXCEPTION 'Quoted hotel invoice cannot become an unpriced package child'; END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION prevent_quoted_hotel_package_link() FROM PUBLIC;
CREATE TRIGGER prevent_quoted_hotel_package_link BEFORE INSERT ON "PackageComponentLink" FOR EACH ROW EXECUTE FUNCTION prevent_quoted_hotel_package_link();
