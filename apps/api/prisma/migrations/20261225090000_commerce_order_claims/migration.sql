-- AlterTable
ALTER TABLE "commerce_orders" ADD COLUMN     "ordered_for" TEXT,
ADD COLUMN     "purchaser_phone_e164" TEXT;

-- AlterTable
ALTER TABLE "flikker_account_verifications" ADD COLUMN     "order_id" TEXT;

-- CreateTable
CREATE TABLE "commerce_order_claims" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "flikker_account_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "phone_e164" TEXT NOT NULL,
    "receipt" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_order_claims_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commerce_order_claims_order_id_key" ON "commerce_order_claims"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_order_claims_receipt_key" ON "commerce_order_claims"("receipt");

-- CreateIndex
CREATE INDEX "commerce_order_claims_business_id_created_at_idx" ON "commerce_order_claims"("business_id", "created_at");

-- CreateIndex
CREATE INDEX "commerce_order_claims_flikker_account_id_idx" ON "commerce_order_claims"("flikker_account_id");

-- CreateIndex
CREATE INDEX "flikker_account_verifications_order_id_created_at_idx" ON "flikker_account_verifications"("order_id", "created_at");

-- AddForeignKey
ALTER TABLE "flikker_account_verifications" ADD CONSTRAINT "flikker_account_verifications_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_order_claims" ADD CONSTRAINT "commerce_order_claims_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_order_claims" ADD CONSTRAINT "commerce_order_claims_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "commerce_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_order_claims" ADD CONSTRAINT "commerce_order_claims_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_order_claims" ADD CONSTRAINT "commerce_order_claims_flikker_account_id_fkey" FOREIGN KEY ("flikker_account_id") REFERENCES "flikker_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_order_claims" ADD CONSTRAINT "commerce_order_claims_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- C5.4 (a mano) — Lo declarado al comprar: valores cerrados y coherentes.
-- SELF exige el celular del comprador; pedidos anteriores quedan en NULL.
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_purchaser_check" CHECK (
  ("ordered_for" IS NULL AND "purchaser_phone_e164" IS NULL)
  OR ("ordered_for" = 'SELF' AND "purchaser_phone_e164" IS NOT NULL)
  OR ("ordered_for" = 'OTHER')
);
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_purchaser_phone_check" CHECK (
  "purchaser_phone_e164" IS NULL OR "purchaser_phone_e164" ~ '^\+[1-9][0-9]{7,14}$'
);

-- Fijos desde la creación: nadie (ni el reclamo ni el panel) puede
-- reemplazar el celular declarado del comprador.
CREATE OR REPLACE FUNCTION commerce_orders_purchaser_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW."ordered_for" IS DISTINCT FROM OLD."ordered_for"
     OR NEW."purchaser_phone_e164" IS DISTINCT FROM OLD."purchaser_phone_e164" THEN
    RAISE EXCEPTION 'commerce_orders: el comprador declarado no se puede cambiar';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER commerce_orders_purchaser_immutable
  BEFORE UPDATE OF "ordered_for", "purchaser_phone_e164" ON "commerce_orders"
  FOR EACH ROW EXECUTE FUNCTION commerce_orders_purchaser_immutable();

-- Un código es de login de tienda, de reclamo de un pedido o de Mi Flikker:
-- nunca de dos ámbitos a la vez.
ALTER TABLE "flikker_account_verifications" ADD CONSTRAINT "flikker_account_verifications_scope_check" CHECK (
  NOT ("store_id" IS NOT NULL AND "order_id" IS NOT NULL)
);

-- Comprobante: formato y celular verificado con forma E.164; inmutable.
ALTER TABLE "commerce_order_claims" ADD CONSTRAINT "commerce_order_claims_shape_check" CHECK (
  "receipt" ~ '^RC-[0-9A-Z]{8}$' AND "phone_e164" ~ '^\+[1-9][0-9]{7,14}$'
);
CREATE OR REPLACE FUNCTION commerce_order_claims_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'commerce_order_claims: el comprobante es inmutable';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER commerce_order_claims_immutable
  BEFORE UPDATE ON "commerce_order_claims"
  FOR EACH ROW EXECUTE FUNCTION commerce_order_claims_immutable();
