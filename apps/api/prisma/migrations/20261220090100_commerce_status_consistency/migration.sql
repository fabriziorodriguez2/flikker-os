-- Flikker Commerce C3.5 — Coherencia entre estado y modalidad, garantizada
-- por la base (separada de la anterior: un valor nuevo de un enum no se
-- puede usar en la misma transacción que lo agrega).
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_status_fulfillment_check" CHECK (
  (status NOT IN ('READY_FOR_PICKUP', 'PICKED_UP') OR fulfillment = 'PICKUP')
  AND (status NOT IN ('READY_FOR_DELIVERY', 'OUT_FOR_DELIVERY', 'DELIVERED') OR fulfillment = 'DELIVERY')
);
-- Completado exige cobrado (o devolución posterior registrada / pendiente).
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_completed_paid_check" CHECK (
  status <> 'COMPLETED' OR payment_status IN ('PAID', 'REFUND_PENDING', 'REFUNDED')
);
