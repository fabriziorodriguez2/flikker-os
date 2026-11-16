-- Flikker Commerce C3.3 — pedidos, líneas (snapshot), historial, outbox,
-- reservas de stock, pagos, idempotencia y solicitudes del comprador.
-- Solo aditiva: tablas y enums nuevos y columnas con valor por defecto en
-- commerce_stores. No toca datos existentes.

-- CreateEnum
CREATE TYPE "CommerceOrderStatus" AS ENUM ('PENDING_PAYMENT', 'PENDING_ACCEPTANCE', 'ACCEPTED', 'PREPARING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'PICKED_UP', 'DELIVERED', 'COMPLETED', 'REJECTED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "CommercePaymentStatus" AS ENUM ('PENDING', 'PROCESSING', 'PAID', 'FAILED', 'REFUND_PENDING', 'REFUNDED', 'VOIDED');

-- CreateEnum
CREATE TYPE "CommerceFulfillment" AS ENUM ('PICKUP', 'DELIVERY');

-- CreateEnum
CREATE TYPE "CommercePaymentMethod" AS ENUM ('CASH_ON_PICKUP', 'CASH_ON_DELIVERY', 'MERCADO_PAGO');

-- CreateEnum
CREATE TYPE "CommerceOrderActor" AS ENUM ('BUYER', 'STAFF', 'SYSTEM', 'PROVIDER');

-- CreateEnum
CREATE TYPE "CommerceReservationStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'RELEASED');

-- CreateEnum
CREATE TYPE "CommercePaymentProvider" AS ENUM ('OFFLINE', 'SIMULATED', 'MERCADOPAGO');

-- CreateEnum
CREATE TYPE "CommerceOrderRequestType" AS ENUM ('CANCELLATION', 'RETURN', 'WITHDRAWAL');

-- CreateEnum
CREATE TYPE "CommerceOrderRequestStatus" AS ENUM ('OPEN', 'ACCEPTED', 'DECLINED', 'WITHDRAWN_BY_BUYER');

-- CreateEnum
CREATE TYPE "CommerceOutboxStatus" AS ENUM ('PENDING', 'DISPATCHED', 'FAILED');

-- AlterTable
ALTER TABLE "commerce_stores" ADD COLUMN     "acceptance_timeout_minutes" INTEGER NOT NULL DEFAULT 20,
ADD COLUMN     "attention_alert_minutes" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "next_order_number" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "operators_can_confirm_cash" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "commerce_orders" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "test" BOOLEAN NOT NULL DEFAULT false,
    "idempotency_key" TEXT NOT NULL,
    "quote_hash" TEXT NOT NULL,
    "status" "CommerceOrderStatus" NOT NULL,
    "payment_status" "CommercePaymentStatus" NOT NULL,
    "payment_method" "CommercePaymentMethod" NOT NULL,
    "fulfillment" "CommerceFulfillment" NOT NULL,
    "customer_id" TEXT,
    "flikker_account_id" TEXT,
    "buyer_name" TEXT NOT NULL,
    "buyer_phone_e164" TEXT NOT NULL,
    "buyer_email" TEXT,
    "delivery_address" JSONB,
    "buyer_notes" TEXT,
    "currency" TEXT NOT NULL,
    "subtotal" DECIMAL(12,2) NOT NULL,
    "delivery_fee" DECIMAL(12,2) NOT NULL,
    "discount_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL,
    "pricing_version" INTEGER NOT NULL DEFAULT 1,
    "store_snapshot" JSONB NOT NULL,
    "terms_version" TEXT NOT NULL,
    "withdrawal" JSONB NOT NULL,
    "promo_consent" JSONB,
    "consent_version" TEXT,
    "placed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_at" TIMESTAMP(3),
    "preparing_at" TIMESTAMP(3),
    "ready_at" TIMESTAMP(3),
    "out_for_delivery_at" TIMESTAMP(3),
    "fulfilled_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "rejected_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "expired_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "estimated_ready_at" TIMESTAMP(3),
    "paid_at" TIMESTAMP(3),
    "payment_confirmed_by_id" TEXT,
    "refunded_at" TIMESTAMP(3),
    "refunded_by_id" TEXT,
    "close_reason" TEXT,
    "close_note" TEXT,
    "closed_by" "CommerceOrderActor",
    "needs_attention" TEXT,
    "requested_for" TIMESTAMP(3),
    "tracking_token_hash" TEXT,
    "pii_anonymized_at" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_order_items" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "product_id" TEXT,
    "variant_id" TEXT,
    "product_name" TEXT NOT NULL,
    "variant_name" TEXT,
    "sku" TEXT,
    "options" JSONB NOT NULL,
    "base_price" DECIMAL(12,2) NOT NULL,
    "options_total" DECIMAL(12,2) NOT NULL,
    "unit_price" DECIMAL(12,2) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "line_total" DECIMAL(12,2) NOT NULL,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "commerce_order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_order_events" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "from_status" "CommerceOrderStatus",
    "to_status" "CommerceOrderStatus",
    "payment_from" "CommercePaymentStatus",
    "payment_to" "CommercePaymentStatus",
    "actor_type" "CommerceOrderActor" NOT NULL,
    "actor_user_id" TEXT,
    "reason" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_order_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_order_outbox" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "CommerceOutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatched_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_order_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_stock_reservations" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "variant_id" TEXT,
    "quantity" INTEGER NOT NULL,
    "status" "CommerceReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMP(3),
    "consumed_at" TIMESTAMP(3),
    "released_at" TIMESTAMP(3),
    "release_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_stock_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_payments" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "provider" "CommercePaymentProvider" NOT NULL,
    "provider_payment_id" TEXT,
    "status" "CommercePaymentStatus" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "raw_status" TEXT,
    "confirmed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_idempotency_keys" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "order_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_order_requests" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "type" "CommerceOrderRequestType" NOT NULL,
    "status" "CommerceOrderRequestStatus" NOT NULL DEFAULT 'OPEN',
    "receipt_number" TEXT NOT NULL,
    "buyer_message" TEXT,
    "out_of_term" BOOLEAN NOT NULL DEFAULT false,
    "store_response" TEXT,
    "legal_basis" TEXT,
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_order_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commerce_orders_tracking_token_hash_key" ON "commerce_orders"("tracking_token_hash");

-- CreateIndex
CREATE INDEX "commerce_orders_business_id_status_placed_at_idx" ON "commerce_orders"("business_id", "status", "placed_at");

-- CreateIndex
CREATE INDEX "commerce_orders_store_id_status_expires_at_idx" ON "commerce_orders"("store_id", "status", "expires_at");

-- CreateIndex
CREATE INDEX "commerce_orders_store_id_buyer_phone_e164_status_idx" ON "commerce_orders"("store_id", "buyer_phone_e164", "status");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_orders_store_id_number_key" ON "commerce_orders"("store_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_orders_store_id_idempotency_key_key" ON "commerce_orders"("store_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "commerce_order_items_order_id_position_idx" ON "commerce_order_items"("order_id", "position");

-- CreateIndex
CREATE INDEX "commerce_order_items_business_id_idx" ON "commerce_order_items"("business_id");

-- CreateIndex
CREATE INDEX "commerce_order_events_order_id_created_at_idx" ON "commerce_order_events"("order_id", "created_at");

-- CreateIndex
CREATE INDEX "commerce_order_events_business_id_type_created_at_idx" ON "commerce_order_events"("business_id", "type", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_order_outbox_dedupe_key_key" ON "commerce_order_outbox"("dedupe_key");

-- CreateIndex
CREATE INDEX "commerce_order_outbox_status_available_at_idx" ON "commerce_order_outbox"("status", "available_at");

-- CreateIndex
CREATE INDEX "commerce_order_outbox_order_id_idx" ON "commerce_order_outbox"("order_id");

-- CreateIndex
CREATE INDEX "commerce_stock_reservations_order_id_idx" ON "commerce_stock_reservations"("order_id");

-- CreateIndex
CREATE INDEX "commerce_stock_reservations_status_expires_at_idx" ON "commerce_stock_reservations"("status", "expires_at");

-- CreateIndex
CREATE INDEX "commerce_stock_reservations_business_id_idx" ON "commerce_stock_reservations"("business_id");

-- CreateIndex
CREATE INDEX "commerce_payments_order_id_idx" ON "commerce_payments"("order_id");

-- CreateIndex
CREATE INDEX "commerce_payments_business_id_idx" ON "commerce_payments"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_payments_provider_provider_payment_id_key" ON "commerce_payments"("provider", "provider_payment_id");

-- CreateIndex
CREATE INDEX "commerce_idempotency_keys_created_at_idx" ON "commerce_idempotency_keys"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_idempotency_keys_business_id_scope_key_key" ON "commerce_idempotency_keys"("business_id", "scope", "key");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_order_requests_receipt_number_key" ON "commerce_order_requests"("receipt_number");

-- CreateIndex
CREATE INDEX "commerce_order_requests_order_id_idx" ON "commerce_order_requests"("order_id");

-- CreateIndex
CREATE INDEX "commerce_order_requests_business_id_status_idx" ON "commerce_order_requests"("business_id", "status");

-- AddForeignKey
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "commerce_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_order_items" ADD CONSTRAINT "commerce_order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_order_events" ADD CONSTRAINT "commerce_order_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_order_outbox" ADD CONSTRAINT "commerce_order_outbox_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_stock_reservations" ADD CONSTRAINT "commerce_stock_reservations_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_payments" ADD CONSTRAINT "commerce_payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_order_requests" ADD CONSTRAINT "commerce_order_requests_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Invariantes que la base garantiza aunque el código falle.
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_amounts_check"
  CHECK (subtotal >= 0 AND delivery_fee >= 0 AND discount_total >= 0 AND total >= 0 AND number > 0);
ALTER TABLE "commerce_order_items" ADD CONSTRAINT "commerce_order_items_quantity_check"
  CHECK (quantity > 0 AND unit_price >= 0 AND line_total >= 0);
ALTER TABLE "commerce_stock_reservations" ADD CONSTRAINT "commerce_stock_reservations_quantity_check"
  CHECK (quantity > 0);
ALTER TABLE "commerce_stores" ADD CONSTRAINT "commerce_stores_order_timing_check"
  CHECK (next_order_number > 0 AND acceptance_timeout_minutes BETWEEN 5 AND 120 AND attention_alert_minutes BETWEEN 1 AND 60);
