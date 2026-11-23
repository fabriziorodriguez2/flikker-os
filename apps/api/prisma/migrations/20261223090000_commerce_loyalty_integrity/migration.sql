-- AlterTable
ALTER TABLE "commerce_loyalty_credits" ADD COLUMN     "unlock_evaluated_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "commerce_orders" ADD COLUMN     "buyer_linked_at" TIMESTAMP(3),
ADD COLUMN     "loyalty_snapshot" JSONB;


-- C5.1 (a mano) — Desbloqueos pendientes de evaluar: el worker los busca.
CREATE INDEX "commerce_loyalty_credits_unlock_pending_idx" ON "commerce_loyalty_credits"("credited_at") WHERE "status" = 'CREDITED' AND "unlock_evaluated_at" IS NULL;

-- Una devolución parcial nunca supera el total ni es negativa.
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_refunded_amount_check" CHECK ("refunded_amount" >= 0 AND "refunded_amount" <= "total");
