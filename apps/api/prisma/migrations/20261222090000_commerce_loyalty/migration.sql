-- CreateEnum
CREATE TYPE "CommerceLoyaltyCreditStatus" AS ENUM ('PENDING', 'CREDITED', 'NOT_ELIGIBLE', 'REVERSED');

-- CreateEnum
CREATE TYPE "CommerceLoyaltyEntryType" AS ENUM ('EVALUATED', 'CREDITED', 'ADJUSTED', 'REVERSED', 'REVIEW_OPENED', 'REVIEW_RESOLVED');

-- AlterTable
ALTER TABLE "commerce_orders" ADD COLUMN     "refunded_amount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "commerce_stores" ADD COLUMN     "loyalty_min_amount" DECIMAL(12,2),
ADD COLUMN     "loyalty_stamps_enabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "commerce_loyalty_credits" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "customer_id" TEXT,
    "incentive_definition_id" TEXT,
    "status" "CommerceLoyaltyCreditStatus" NOT NULL,
    "reason" TEXT NOT NULL,
    "occurred_at" TIMESTAMP(3),
    "local_day" TEXT,
    "eligible_amount" DECIMAL(12,2),
    "min_amount_applied" DECIMAL(12,2),
    "idempotency_key" TEXT NOT NULL,
    "review_status" TEXT,
    "review_reason" TEXT,
    "review_reward_goal_id" TEXT,
    "review_resolved_at" TIMESTAMP(3),
    "review_resolved_by_id" TEXT,
    "credited_at" TIMESTAMP(3),
    "reversed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_loyalty_credits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_loyalty_entries" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "credit_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "customer_id" TEXT,
    "type" "CommerceLoyaltyEntryType" NOT NULL,
    "reason" TEXT NOT NULL,
    "delta" INTEGER NOT NULL DEFAULT 0,
    "eligible_amount" DECIMAL(12,2),
    "local_day" TEXT,
    "trigger" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_loyalty_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commerce_loyalty_credits_order_id_key" ON "commerce_loyalty_credits"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_loyalty_credits_idempotency_key_key" ON "commerce_loyalty_credits"("idempotency_key");

-- CreateIndex
CREATE INDEX "commerce_loyalty_credits_business_id_customer_id_status_loc_idx" ON "commerce_loyalty_credits"("business_id", "customer_id", "status", "local_day");

-- CreateIndex
CREATE INDEX "commerce_loyalty_credits_business_id_review_status_idx" ON "commerce_loyalty_credits"("business_id", "review_status");

-- CreateIndex
CREATE INDEX "commerce_loyalty_entries_credit_id_created_at_idx" ON "commerce_loyalty_entries"("credit_id", "created_at");

-- CreateIndex
CREATE INDEX "commerce_loyalty_entries_business_id_created_at_idx" ON "commerce_loyalty_entries"("business_id", "created_at");

-- AddForeignKey
ALTER TABLE "commerce_loyalty_credits" ADD CONSTRAINT "commerce_loyalty_credits_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_loyalty_credits" ADD CONSTRAINT "commerce_loyalty_credits_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_loyalty_credits" ADD CONSTRAINT "commerce_loyalty_credits_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_loyalty_entries" ADD CONSTRAINT "commerce_loyalty_entries_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_loyalty_entries" ADD CONSTRAINT "commerce_loyalty_entries_credit_id_fkey" FOREIGN KEY ("credit_id") REFERENCES "commerce_loyalty_credits"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- C5.1 (a mano) — Coherencia del estado de elegibilidad.
ALTER TABLE "commerce_loyalty_credits" ADD CONSTRAINT "commerce_loyalty_credits_state_check" CHECK (
  ("status" <> 'CREDITED' OR ("customer_id" IS NOT NULL AND "occurred_at" IS NOT NULL AND "local_day" IS NOT NULL AND "credited_at" IS NOT NULL))
  AND ("status" <> 'REVERSED' OR ("credited_at" IS NOT NULL AND "reversed_at" IS NOT NULL AND "local_day" IS NOT NULL))
  AND ("local_day" IS NULL OR "local_day" ~ '^\d{4}-\d{2}-\d{2}$')
  AND ("review_status" IS NULL OR "review_status" IN ('OPEN', 'RESOLVED'))
  AND ("review_status" IS NULL OR "status" = 'REVERSED')
);

ALTER TABLE "commerce_loyalty_entries" ADD CONSTRAINT "commerce_loyalty_entries_delta_check" CHECK ("delta" IN (-1, 0, 1));

-- El registro de movimientos solo crece: una reversión es un movimiento
-- compensatorio, nunca la edición de uno anterior. (DELETE queda permitido
-- para el borrado en cascada de un negocio.)
CREATE OR REPLACE FUNCTION commerce_loyalty_entries_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'commerce_loyalty_entries is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "commerce_loyalty_entries_no_update"
  BEFORE UPDATE ON "commerce_loyalty_entries"
  FOR EACH ROW EXECUTE FUNCTION commerce_loyalty_entries_immutable();

-- Lo que el cálculo de progreso necesita: créditos vigentes por cliente y día.
CREATE INDEX "commerce_loyalty_credits_progress_idx" ON "commerce_loyalty_credits"("business_id", "customer_id", "occurred_at") WHERE "status" = 'CREDITED';
