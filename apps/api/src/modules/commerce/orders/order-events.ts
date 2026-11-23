import { Prisma } from '@prisma/client';
import type {
  CommerceOrderActor,
  CommerceOrderStatus,
  CommercePaymentStatus,
} from '@prisma/client';

/**
 * C3.3 — Eventos del pedido. Cada cambio escribe, en la MISMA transacción:
 *  - una fila en `commerce_order_events` (historial del panel), y
 *  - un mensaje en `commerce_order_outbox` (lo consumen C3.4 —avisos— y la
 *    fidelización). `dedupe_key` = `{orderId}:{tipo}`: un reintento de la
 *    transición, del job o de un pago nunca produce un segundo evento.
 *
 * Nada de esto envía mensajes: en C3.3 el outbox solo se acumula.
 * Ningún payload lleva datos personales (nombre, teléfono, dirección).
 */

export type OrderEventType =
  | 'order_created'
  | 'order_accepted'
  | 'order_rejected'
  | 'order_preparing'
  | 'order_ready'
  | 'order_ready_for_delivery'
  | 'order_out_for_delivery'
  | 'order_fulfilled'
  | 'order_completed'
  | 'order_cancelled'
  | 'order_expired'
  | 'order_attention_required'
  | 'payment_processing'
  | 'payment_failed'
  | 'payment_confirmed'
  | 'payment_mismatch'
  | 'refund_required'
  | 'refund_completed'
  | 'stock_released'
  | 'request_opened'
  | 'request_decided'
  // C5.4 — Un pedido de invitado quedó vinculado por reclamo (sin avisos:
  // solo dispara la fidelización, de forma durable).
  | 'buyer_linked';

/** Los que van al outbox (los demás quedan solo en el historial). */
const OUTBOX_TYPES = new Set<OrderEventType>([
  'order_created',
  'order_accepted',
  'order_rejected',
  'order_preparing',
  'order_ready',
  'order_ready_for_delivery',
  'order_out_for_delivery',
  'order_fulfilled',
  'order_completed',
  'order_cancelled',
  'order_expired',
  'order_attention_required',
  'payment_confirmed',
  'payment_mismatch',
  'refund_required',
  'refund_completed',
  // C3.4: las solicitudes del comprador también avisan (comprobante y alerta).
  'request_opened',
  'request_decided',
  'buyer_linked',
]);

export interface OrderRef {
  id: string;
  businessId: string;
  storeId: string;
  number: number;
  test: boolean;
  status: CommerceOrderStatus;
  paymentStatus: CommercePaymentStatus;
  fulfillment: string;
  paymentMethod: string;
  currency: string;
  total: Prisma.Decimal | string;
  customerId: string | null;
  flikkerAccountId: string | null;
}

export interface RecordEventInput {
  type: OrderEventType;
  actorType: CommerceOrderActor;
  actorUserId?: string | null;
  fromStatus?: CommerceOrderStatus | null;
  toStatus?: CommerceOrderStatus | null;
  paymentFrom?: CommercePaymentStatus | null;
  paymentTo?: CommercePaymentStatus | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
  /** Para eventos que pueden repetirse legítimamente (p. ej. por pago). */
  dedupeSuffix?: string;
}

/**
 * Contrato del evento para los consumidores. Para la fidelización:
 * `loyalty.claimKey` es la clave de `DomainEventClaimService.claimOnce` (una
 * sola acreditación por pedido, aunque el evento se procese dos veces) y
 * `loyalty.reversalKey` la de la reversión si después se devuelve.
 */
export function outboxPayload(
  order: OrderRef,
  type: OrderEventType,
  at: Date,
  extra: Record<string, unknown> = {},
) {
  const eligible =
    !order.test && Boolean(order.flikkerAccountId || order.customerId);
  return {
    v: 1,
    type,
    occurredAt: at.toISOString(),
    orderId: order.id,
    businessId: order.businessId,
    storeId: order.storeId,
    number: order.number,
    test: order.test,
    status: order.status,
    paymentStatus: order.paymentStatus,
    fulfillment: order.fulfillment,
    paymentMethod: order.paymentMethod,
    total:
      typeof order.total === 'string' ? order.total : order.total.toFixed(2),
    currency: order.currency,
    customerId: order.customerId,
    flikkerAccountId: order.flikkerAccountId,
    ...(type === 'order_completed' ||
    type === 'refund_required' ||
    type === 'refund_completed'
      ? {
          loyalty: {
            // Solo pedidos de verdad, de una identidad verificada (D4),
            // pagados y completados. Un invitado no suma (puede reclamar después).
            eligible: type === 'order_completed' && eligible,
            claimKey: `commerce_order_reward:${order.id}`,
            reversalKey: `commerce_order_reward_reversal:${order.id}`,
            // C3.5 — Día local de la tienda en que se completó: con
            // (businessId, customerId, localDay) el consumidor evita acreditar
            // dos veces si ese mismo día el cliente también registró una
            // visita presencial (regla de Flikker Pass, a definir en la integración).
            localDay:
              (extra.meta as { localDay?: string } | null | undefined)
                ?.localDay ?? null,
          },
        }
      : {}),
    ...extra,
  };
}

export async function recordOrderEvent(
  tx: Prisma.TransactionClient,
  order: OrderRef,
  input: RecordEventInput,
  at = new Date(),
) {
  const event = await tx.commerceOrderEvent.create({
    data: {
      orderId: order.id,
      businessId: order.businessId,
      type: input.type,
      fromStatus: input.fromStatus ?? null,
      toStatus: input.toStatus ?? null,
      paymentFrom: input.paymentFrom ?? null,
      paymentTo: input.paymentTo ?? null,
      actorType: input.actorType,
      actorUserId: input.actorUserId ?? null,
      reason: input.reason ?? null,
      metadata: (input.metadata ?? undefined) as
        | Prisma.InputJsonValue
        | undefined,
      createdAt: at,
    },
  });
  if (OUTBOX_TYPES.has(input.type)) {
    const dedupeKey = `${order.id}:${input.type}${input.dedupeSuffix ? `:${input.dedupeSuffix}` : ''}`;
    // ON CONFLICT DO NOTHING: la unicidad la garantiza la base, no el código.
    await tx.$executeRaw`
      INSERT INTO commerce_order_outbox (id, business_id, order_id, type, dedupe_key, payload, status, attempts, available_at, created_at)
      VALUES (gen_random_uuid(), ${order.businessId}, ${order.id}, ${input.type}, ${dedupeKey},
              ${JSON.stringify(
                outboxPayload(order, input.type, at, {
                  eventId: event.id,
                  reason: input.reason ?? null,
                  meta: input.metadata ?? null,
                }),
              )}::jsonb,
              'PENDING', 0, ${at}, ${at})
      ON CONFLICT (dedupe_key) DO NOTHING`;
  }
  return event;
}
