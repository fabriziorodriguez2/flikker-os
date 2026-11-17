-- Flikker Commerce C3.5 — resiliencia: estado "listo para salir" (delivery),
-- orden de los avisos por pedido (seq del outbox), conciliación de pagos y
-- registro de avisos del proveedor (webhooks). Aditiva.

-- AlterEnum
ALTER TYPE "CommerceOrderStatus" ADD VALUE 'READY_FOR_DELIVERY';

-- DropIndex
DROP INDEX "commerce_notifications_order_id_idx";

-- AlterTable
ALTER TABLE "commerce_notifications" ADD COLUMN     "event_seq" INTEGER;

-- AlterTable
ALTER TABLE "commerce_order_outbox" ADD COLUMN     "seq" SERIAL NOT NULL;

-- AlterTable
ALTER TABLE "commerce_payments" ADD COLUMN     "check_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "last_checked_at" TIMESTAMP(3),
ADD COLUMN     "next_check_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "commerce_payment_events" (
    "id" TEXT NOT NULL,
    "provider" "CommercePaymentProvider" NOT NULL,
    "provider_event_id" TEXT NOT NULL,
    "provider_payment_id" TEXT,
    "payload_hash" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMP(3),
    "result" TEXT,

    CONSTRAINT "commerce_payment_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "commerce_payment_events_provider_payment_id_idx" ON "commerce_payment_events"("provider_payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_payment_events_provider_provider_event_id_key" ON "commerce_payment_events"("provider", "provider_event_id");

-- CreateIndex
CREATE INDEX "commerce_notifications_order_id_event_seq_idx" ON "commerce_notifications"("order_id", "event_seq");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_order_outbox_seq_key" ON "commerce_order_outbox"("seq");

-- CreateIndex
CREATE INDEX "commerce_payments_status_next_check_at_idx" ON "commerce_payments"("status", "next_check_at");

-- Los avisos existentes toman el orden de su evento.
UPDATE "commerce_notifications" n SET "event_seq" = o."seq" FROM "commerce_order_outbox" o WHERE o."id" = n."outbox_id" AND n."event_seq" IS NULL;
