-- Commerce C3.2 — checkout (solo aditiva: nada se borra ni se reescribe).
-- * ConsentSource.COMMERCE_CHECKOUT: casilla opcional de promociones del checkout.
-- * commerce_stores.payment_methods: medios de pago por modalidad (D1).
-- * commerce_stores.orders_paused_*: pausar la recepción de pedidos.
ALTER TYPE "ConsentSource" ADD VALUE 'COMMERCE_CHECKOUT';

-- AlterTable
ALTER TABLE "commerce_stores" ADD COLUMN     "orders_paused_at" TIMESTAMP(3),
ADD COLUMN     "orders_paused_reason" TEXT,
ADD COLUMN     "orders_paused_until" TIMESTAMP(3),
ADD COLUMN     "payment_methods" JSONB;
