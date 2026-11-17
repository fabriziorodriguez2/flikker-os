import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  trackingAvailable,
  trackingToken,
  trackingTokenHash,
} from '../orders/tracking-token';

/** Umbrales de "Pedidos con problemas". */
export const PROBLEM_THRESHOLDS = {
  paymentProcessingMinutes: 15,
  requestOpenHours: 24,
};

export interface ProblemItem {
  orderId: string;
  businessId: string;
  storeId: string;
  number: number;
  test: boolean;
  since: string;
  detail: string;
  /** Id de la cosa a reparar (evento, aviso, pago), si aplica. */
  refId?: string;
}

/**
 * C3.5 — Integridad y "Pedidos con problemas".
 *
 * - `invariants()`: reglas que NUNCA deberían romperse entre pedido, pago,
 *   stock y modalidad. Algunas también las garantiza la base (CHECK); el
 *   resto se vigila acá. Se usa en tests después de cada recorrido y en la
 *   vista de administración.
 * - `problems()`: lo que necesita que alguien mire. Solo ids, números y
 *   motivos: ningún dato personal.
 * - Mantenimiento: poda de lo que ya no sirve (outbox despachado, claves de
 *   idempotencia viejas, alertas resueltas) y rehash de enlaces tras rotar
 *   la clave de seguimiento.
 */
@Injectable()
export class CommerceIntegrityService {
  private readonly logger = new Logger(CommerceIntegrityService.name);

  constructor(private readonly prisma: PrismaService) {}

  async invariants(businessId?: string) {
    const scope = businessId
      ? Prisma.sql`AND o.business_id = ${businessId}`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      { rule: string; order_id: string }[]
    >`
      SELECT 'COMPLETED_WITHOUT_PAYMENT' AS rule, o.id AS order_id FROM commerce_orders o
       WHERE o.status = 'COMPLETED' AND o.payment_status NOT IN ('PAID','REFUND_PENDING','REFUNDED') ${scope}
      UNION ALL
      SELECT 'ACTIVE_RESERVATION_ON_CLOSED_ORDER', o.id FROM commerce_orders o
        JOIN commerce_stock_reservations r ON r.order_id = o.id
       WHERE r.status = 'ACTIVE' AND o.status IN ('COMPLETED','REJECTED','CANCELLED','EXPIRED') ${scope}
      UNION ALL
      SELECT 'ACTIVE_RESERVATION_AFTER_ACCEPTANCE', o.id FROM commerce_orders o
        JOIN commerce_stock_reservations r ON r.order_id = o.id
       WHERE r.status = 'ACTIVE' AND o.status IN ('ACCEPTED','PREPARING','READY_FOR_PICKUP','READY_FOR_DELIVERY','OUT_FOR_DELIVERY','PICKED_UP','DELIVERED') ${scope}
      UNION ALL
      SELECT 'RESERVATION_ON_TEST_ORDER', o.id FROM commerce_orders o
        JOIN commerce_stock_reservations r ON r.order_id = o.id
       WHERE o.test ${scope}
      UNION ALL
      SELECT 'PAID_ON_CLOSED_ORDER', o.id FROM commerce_orders o
       WHERE o.payment_status = 'PAID' AND o.status IN ('REJECTED','CANCELLED','EXPIRED') ${scope}
      UNION ALL
      SELECT 'PENDING_WITHOUT_EXPIRY', o.id FROM commerce_orders o
       WHERE o.status IN ('PENDING_PAYMENT','PENDING_ACCEPTANCE') AND o.expires_at IS NULL
         AND o.payment_status IN ('PENDING','FAILED') ${scope}
      UNION ALL
      SELECT 'FULFILLMENT_STATUS_MISMATCH', o.id FROM commerce_orders o
       WHERE ((o.status IN ('READY_FOR_PICKUP','PICKED_UP') AND o.fulfillment <> 'PICKUP')
          OR (o.status IN ('READY_FOR_DELIVERY','OUT_FOR_DELIVERY','DELIVERED') AND o.fulfillment <> 'DELIVERY')) ${scope}
      UNION ALL
      SELECT 'DUPLICATE_SENT_NOTIFICATION', n.order_id FROM commerce_notifications n
        JOIN commerce_orders o ON o.id = n.order_id
       WHERE n.status = 'SENT' ${scope}
       GROUP BY n.order_id, n.template, n.outbox_id HAVING count(*) > 1
      LIMIT 500`;
    const byRule: Record<string, string[]> = {};
    for (const r of rows) (byRule[r.rule] ??= []).push(r.order_id);
    return { ok: rows.length === 0, violations: byRule };
  }

  async problems(now = new Date()) {
    const since = (m: number) => new Date(now.getTime() - m * 60_000);
    const order = {
      select: {
        id: true,
        businessId: true,
        storeId: true,
        number: true,
        test: true,
      },
    } as const;
    const item = (
      o: {
        id: string;
        businessId: string;
        storeId: string;
        number: number;
        test: boolean;
      },
      at: Date,
      detail: string,
      refId?: string,
    ): ProblemItem => ({
      orderId: o.id,
      businessId: o.businessId,
      storeId: o.storeId,
      number: o.number,
      test: o.test,
      since: at.toISOString(),
      detail,
      ...(refId ? { refId } : {}),
    });

    const [
      slowPayments,
      paidUnanswered,
      deadEvents,
      failedNotifications,
      refunds,
      openRequests,
      attention,
      integrity,
    ] = await Promise.all([
      this.prisma.commercePayment.findMany({
        where: {
          provider: { not: 'OFFLINE' },
          status: { in: ['PENDING', 'PROCESSING'] },
          createdAt: {
            lte: since(PROBLEM_THRESHOLDS.paymentProcessingMinutes),
          },
        },
        include: { order },
        take: 100,
      }),
      this.prisma.commerceOrder.findMany({
        where: { needsAttention: 'PAID_UNANSWERED' },
        ...order,
        take: 100,
      }),
      this.prisma.commerceOrderOutbox.findMany({
        where: { status: 'DEAD' },
        include: { order },
        take: 100,
      }),
      this.prisma.commerceNotification.findMany({
        where: { status: 'DEAD' },
        include: { order },
        take: 100,
      }),
      this.prisma.commerceOrder.findMany({
        where: { paymentStatus: 'REFUND_PENDING' },
        select: { ...order.select, updatedAt: true },
        take: 100,
      }),
      this.prisma.commerceOrderRequest.findMany({
        where: {
          status: 'OPEN',
          createdAt: { lte: since(PROBLEM_THRESHOLDS.requestOpenHours * 60) },
        },
        include: { order },
        take: 100,
      }),
      this.prisma.commerceOrder.findMany({
        where: {
          needsAttention: {
            in: [
              'AMOUNT_MISMATCH',
              'PAYMENT_UNKNOWN',
              'PAYMENT_STUCK',
              'DUPLICATE_PAYMENT',
              'UNEXPECTED_PAYMENT',
              'PAID_AFTER_CLOSE',
            ],
          },
        },
        select: { ...order.select, needsAttention: true, updatedAt: true },
        take: 100,
      }),
      this.invariants(),
    ]);
    const inconsistent = Object.entries(integrity.violations).flatMap(
      ([rule, ids]) => ids.map((id) => ({ rule, id })),
    );
    const inconsistentOrders = inconsistent.length
      ? await this.prisma.commerceOrder.findMany({
          where: { id: { in: inconsistent.map((x) => x.id) } },
          ...order,
        })
      : [];

    return {
      generatedAt: now.toISOString(),
      thresholds: PROBLEM_THRESHOLDS,
      groups: [
        {
          key: 'PAYMENTS_PROCESSING',
          title: 'Pagos que llevan demasiado tiempo procesándose',
          items: slowPayments.map((p) =>
            item(
              p.order,
              p.createdAt,
              `Pago ${p.status.toLowerCase()} con ${p.provider}`,
              p.providerPaymentId ?? p.id,
            ),
          ),
        },
        {
          key: 'PAID_UNANSWERED',
          title: 'Pedidos cobrados sin respuesta',
          items: paidUnanswered.map((o) =>
            item(o, now, 'Cobrado y el comercio no respondió'),
          ),
        },
        {
          key: 'PAYMENT_REVIEW',
          title: 'Pagos que necesitan revisión',
          items: attention.map((o) =>
            item(o, o.updatedAt, o.needsAttention ?? ''),
          ),
        },
        {
          key: 'OUTBOX_DEAD',
          title: 'Eventos agotados (outbox)',
          items: deadEvents.map((e) =>
            item(
              e.order,
              e.createdAt,
              `${e.type}: ${e.lastError ?? ''}`.slice(0, 160),
              e.id,
            ),
          ),
        },
        {
          key: 'NOTIFICATIONS_DEAD',
          title: 'Avisos que no se pudieron enviar',
          items: failedNotifications.map((n) =>
            item(
              n.order,
              n.createdAt,
              `${n.template}: ${n.errorClass ?? ''}`,
              n.id,
            ),
          ),
        },
        {
          key: 'REFUNDS_PENDING',
          title: 'Devoluciones pendientes',
          items: refunds.map((o) =>
            item(o, o.updatedAt, 'El comercio tiene que devolver el dinero'),
          ),
        },
        {
          key: 'RESERVATIONS_INCONSISTENT',
          title: 'Reservas o estados inconsistentes',
          items: inconsistentOrders.map((o) =>
            item(
              o,
              now,
              inconsistent
                .filter((x) => x.id === o.id)
                .map((x) => x.rule)
                .join(', '),
            ),
          ),
        },
        {
          key: 'REQUESTS_OPEN',
          title: 'Solicitudes del comprador sin gestionar',
          items: openRequests.map((r) =>
            item(r.order, r.createdAt, `${r.type} (${r.receiptNumber})`, r.id),
          ),
        },
      ],
    };
  }

  /** Poda: nada de esto se necesita para operar ni para auditar (el historial está en commerce_order_events). */
  async prune(now = new Date()) {
    const days = (d: number) => new Date(now.getTime() - d * 86_400_000);
    const [outbox, keys, alerts, events] = await Promise.all([
      this.prisma.commerceOrderOutbox.deleteMany({
        where: { status: 'DISPATCHED', dispatchedAt: { lt: days(30) } },
      }),
      this.prisma.commerceIdempotencyKey.deleteMany({
        where: { createdAt: { lt: days(7) } },
      }),
      this.prisma.commerceStoreAlert.deleteMany({
        where: { handledAt: { lt: days(90) } },
      }),
      this.prisma.commercePaymentEvent.deleteMany({
        where: { processedAt: { lt: days(180) } },
      }),
    ]);
    const result = {
      outbox: outbox.count,
      idempotencyKeys: keys.count,
      alerts: alerts.count,
      paymentEvents: events.count,
    };
    if (Object.values(result).some(Boolean))
      this.logger.log(`Poda de Commerce: ${JSON.stringify(result)}`);
    return result;
  }

  /**
   * Tras rotar COMMERCE_TRACKING_SECRET: recalcula el hash de cada enlace con
   * la clave nueva. Los enlaces viejos dejan de funcionar (los compradores con
   * email reciben el nuevo en el próximo aviso; el resto, por recuperación
   * asistida). Idempotente y por lotes. Devuelve cuántos pedidos por negocio.
   * `businessIds` limita el alcance (tests que comparten base; como el claim
   * del outbox): en operación se recalcula todo.
   */
  async rehashTrackingTokens(batch = 500, businessIds?: string[]) {
    if (!trackingAvailable()) throw new Error('TRACKING_UNAVAILABLE');
    const perBusiness = new Map<string, number>();
    let cursor: string | undefined;
    for (;;) {
      const rows = await this.prisma.commerceOrder.findMany({
        where: {
          trackingTokenHash: { not: null },
          ...(businessIds ? { businessId: { in: businessIds } } : {}),
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        select: {
          id: true,
          businessId: true,
          trackingTokenVersion: true,
          trackingTokenHash: true,
        },
        orderBy: { id: 'asc' },
        take: batch,
      });
      if (!rows.length) break;
      for (const r of rows) {
        const hash = trackingTokenHash(
          trackingToken(r.id, r.trackingTokenVersion),
        );
        if (hash !== r.trackingTokenHash) {
          await this.prisma.commerceOrder.update({
            where: { id: r.id },
            data: { trackingTokenHash: hash },
          });
          perBusiness.set(
            r.businessId,
            (perBusiness.get(r.businessId) ?? 0) + 1,
          );
        }
      }
      cursor = rows[rows.length - 1].id;
    }
    return perBusiness;
  }
}
