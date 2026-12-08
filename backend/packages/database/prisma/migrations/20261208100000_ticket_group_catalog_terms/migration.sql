-- AlterTable
ALTER TABLE "TicketGroup" ADD COLUMN     "buyingAdultPrice" DECIMAL(18,2),
ADD COLUMN     "buyingChildPrice" DECIMAL(18,2),
ADD COLUMN     "buyingCurrencyCode" TEXT,
ADD COLUMN     "buyingInfantPrice" DECIMAL(18,2),
ADD COLUMN     "groupCategory" TEXT,
ADD COLUMN     "groupName" TEXT,
ADD COLUMN     "pnr" TEXT,
ADD COLUMN     "sellingAdultPrice" DECIMAL(18,2),
ADD COLUMN     "sellingChildPrice" DECIMAL(18,2),
ADD COLUMN     "sellingCurrencyCode" TEXT,
ADD COLUMN     "sellingInfantPrice" DECIMAL(18,2),
ADD COLUMN     "supplierId" TEXT;

-- CreateIndex
CREATE INDEX "TicketGroup_supplierId_idx" ON "TicketGroup"("supplierId");

-- AddForeignKey
ALTER TABLE "TicketGroup" ADD CONSTRAINT "TicketGroup_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Unknown legacy quotes stay NULL. These values do not create journal entries.
ALTER TABLE "TicketGroup" ADD CONSTRAINT "TicketGroup_catalog_quotes_check" CHECK (
  ("buyingCurrencyCode" IS NULL OR "buyingCurrencyCode" ~ '^[A-Z]{3}$') AND
  ("sellingCurrencyCode" IS NULL OR "sellingCurrencyCode" ~ '^[A-Z]{3}$') AND
  ("buyingAdultPrice" IS NULL OR "buyingAdultPrice" >= 0) AND
  ("buyingChildPrice" IS NULL OR "buyingChildPrice" >= 0) AND
  ("buyingInfantPrice" IS NULL OR "buyingInfantPrice" >= 0) AND
  ("sellingAdultPrice" IS NULL OR "sellingAdultPrice" >= 0) AND
  ("sellingChildPrice" IS NULL OR "sellingChildPrice" >= 0) AND
  ("sellingInfantPrice" IS NULL OR "sellingInfantPrice" >= 0) AND
  (("buyingAdultPrice" IS NULL AND "buyingChildPrice" IS NULL AND "buyingInfantPrice" IS NULL) OR "buyingCurrencyCode" IS NOT NULL) AND
  (("sellingAdultPrice" IS NULL AND "sellingChildPrice" IS NULL AND "sellingInfantPrice" IS NULL) OR "sellingCurrencyCode" IS NOT NULL) AND
  ("groupName" IS NULL OR char_length("groupName") BETWEEN 1 AND 300) AND
  ("groupCategory" IS NULL OR char_length("groupCategory") BETWEEN 1 AND 300) AND
  ("pnr" IS NULL OR char_length("pnr") BETWEEN 1 AND 300)
);
