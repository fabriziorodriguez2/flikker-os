-- Flikker Commerce C3.4 — La numeración de los pedidos de prueba arranca
-- después del mayor número de prueba ya usado en cada tienda (los pedidos de
-- prueba creados en C3.3 tomaban números del contador compartido). Sin esto,
-- el primer pedido de prueba nuevo chocaría con uno existente.
-- Solo datos, idempotente: nunca baja un contador.
UPDATE "commerce_stores" s
   SET "next_test_order_number" = GREATEST(
         s."next_test_order_number",
         COALESCE((SELECT MAX(o."number") + 1 FROM "commerce_orders" o WHERE o."store_id" = s."id" AND o."test"), 1)
       );
