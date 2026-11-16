-- Flikker Commerce C3.4 — notificaciones transaccionales, alertas del panel,
-- arrendamiento y dead-letter del outbox, enlace de seguimiento y aislamiento
-- de los pedidos de prueba (numeración propia). Aditiva: el único índice que
-- se reemplaza (número de pedido por tienda) pasa a ser por tienda y tipo,
-- más amplio que el anterior: los datos existentes lo cumplen.

-- CreateEnum
CREATE TYPE "CommerceNotificationChannel" AS ENUM ('EMAIL');

-- CreateEnum
CREATE TYPE "CommerceNotificationStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED', 'DEAD', 'SKIPPED');

-- AlterEnum
ALTER TYPE "CommerceOrderRequestType" ADD VALUE 'DELIVERY_ISSUE';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "CommerceOutboxStatus" ADD VALUE 'PROCESSING';
ALTER TYPE "CommerceOutboxStatus" ADD VALUE 'DEAD';

-- DropIndex
DROP INDEX "commerce_orders_store_id_number_key";

-- AlterTable
ALTER TABLE "commerce_order_outbox" ADD COLUMN     "locked_by" TEXT,
ADD COLUMN     "locked_until" TIMESTAMP(3),
ADD COLUMN     "requeued_count" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "commerce_orders" ADD COLUMN     "tracking_token_expires_at" TIMESTAMP(3),
ADD COLUMN     "tracking_token_version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "commerce_stores" ADD COLUMN     "next_test_order_number" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "commerce_notifications" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "outbox_id" TEXT,
    "channel" "CommerceNotificationChannel" NOT NULL,
    "template" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "recipient_hash" TEXT,
    "status" "CommerceNotificationStatus" NOT NULL DEFAULT 'PENDING',
    "skip_reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMP(3),
    "locked_by" TEXT,
    "provider" TEXT,
    "provider_message_id" TEXT,
    "error_class" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_store_alerts" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "business_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "order_id" TEXT,
    "kind" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "test" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMP(3),
    "read_by_id" TEXT,
    "handled_at" TIMESTAMP(3),

    CONSTRAINT "commerce_store_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commerce_notifications_dedupe_key_key" ON "commerce_notifications"("dedupe_key");

-- CreateIndex
CREATE INDEX "commerce_notifications_status_next_attempt_at_idx" ON "commerce_notifications"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "commerce_notifications_business_id_created_at_idx" ON "commerce_notifications"("business_id", "created_at");

-- CreateIndex
CREATE INDEX "commerce_notifications_order_id_idx" ON "commerce_notifications"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_store_alerts_seq_key" ON "commerce_store_alerts"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_store_alerts_dedupe_key_key" ON "commerce_store_alerts"("dedupe_key");

-- CreateIndex
CREATE INDEX "commerce_store_alerts_business_id_seq_idx" ON "commerce_store_alerts"("business_id", "seq");

-- CreateIndex
CREATE INDEX "commerce_store_alerts_business_id_handled_at_read_at_idx" ON "commerce_store_alerts"("business_id", "handled_at", "read_at");

-- CreateIndex
CREATE INDEX "commerce_order_outbox_status_locked_until_idx" ON "commerce_order_outbox"("status", "locked_until");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_orders_store_id_test_number_key" ON "commerce_orders"("store_id", "test", "number");

-- AddForeignKey
ALTER TABLE "commerce_notifications" ADD CONSTRAINT "commerce_notifications_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_store_alerts" ADD CONSTRAINT "commerce_store_alerts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Una sola solicitud ABIERTA por pedido y tipo: repetir el pedido no duplica.
CREATE UNIQUE INDEX "commerce_order_requests_one_open_per_type" ON "commerce_order_requests" ("order_id", "type") WHERE status = 'OPEN';
