import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

export type AlertKind =
  | 'NEW_ORDER'
  | 'ATTENTION_DELAY'
  | 'EXPIRING_SOON'
  | 'CANCELLATION_REQUEST'
  | 'RETURN_REQUEST'
  | 'WITHDRAWAL_REQUEST'
  | 'DELIVERY_ISSUE'
  | 'PAYMENT_REVIEW'
  | 'NOTIFICATION_FAILED';

/** Alertas que suenan (si el comercio activó el sonido). */
export const SOUND_ALERTS: readonly AlertKind[] = [
  'NEW_ORDER',
  'ATTENTION_DELAY',
  'EXPIRING_SOON',
  'CANCELLATION_REQUEST',
  'DELIVERY_ISSUE',
];

/** Minutos antes del vencimiento en que se avisa "por vencer". */
export const EXPIRING_SOON_MINUTES = 3;

type Db = Prisma.TransactionClient | PrismaService;

export interface NewAlert {
  businessId: string;
  storeId: string;
  orderId: string | null;
  kind: AlertKind;
  dedupeKey: string;
  message: string;
  test: boolean;
}

/**
 * C3.4 — Alertas del panel. La base es la fuente de verdad: el tiempo real
 * solo avisa que hay algo nuevo (por `seq`), y al reconectar se recupera todo
 * desde acá. `dedupe_key` única: una alerta nunca se crea dos veces aunque el
 * evento o el barrido se procesen varias veces.
 */
@Injectable()
export class OrderAlertsService {
  constructor(private readonly prisma: PrismaService) {}

  /** true = la creó esta llamada (false = ya existía). */
  async raise(db: Db, alert: NewAlert, at = new Date()): Promise<boolean> {
    const n = await db.$executeRaw`
      INSERT INTO commerce_store_alerts (id, business_id, store_id, order_id, kind, dedupe_key, message, test, created_at)
      VALUES (gen_random_uuid(), ${alert.businessId}, ${alert.storeId}, ${alert.orderId}, ${alert.kind},
              ${alert.dedupeKey}, ${alert.message}, ${alert.test}, ${at})
      ON CONFLICT (dedupe_key) DO NOTHING`;
    return n === 1;
  }

  /** El motivo de la alerta ya se resolvió (sin borrar: queda el registro). */
  async handle(
    db: Db,
    where: { orderId: string; kinds?: AlertKind[]; dedupeKey?: string },
    at = new Date(),
  ) {
    return db.commerceStoreAlert.updateMany({
      where: {
        orderId: where.orderId,
        handledAt: null,
        ...(where.kinds ? { kind: { in: where.kinds } } : {}),
        ...(where.dedupeKey ? { dedupeKey: where.dedupeKey } : {}),
      },
      data: { handledAt: at },
    });
  }

  /**
   * Alertas por tiempo (D3), una sola vez por pedido:
   *  - "sin responder" a los `attention_alert_minutes` del comercio;
   *  - "por vencer" a pocos minutos del vencimiento, solo si puede vencer
   *    (no cobrado ni en proceso de cobro).
   * El vencimiento en sí lo hace el motor (OrderLifecycleService), no esto.
   */
  async scanTimers(
    now = new Date(),
  ): Promise<{ attention: number; expiring: number }> {
    const attention = await this.prisma.$executeRaw`
      INSERT INTO commerce_store_alerts (id, business_id, store_id, order_id, kind, dedupe_key, message, test, created_at)
      SELECT gen_random_uuid(), o.business_id, o.store_id, o.id, 'ATTENTION_DELAY', o.id || ':ATTENTION_DELAY',
             CASE WHEN o.test THEN 'Prueba · ' ELSE '' END || 'Pedido #' || o.number || ' sin responder hace ' || s.attention_alert_minutes || ' min',
             o.test, ${now}
        FROM commerce_orders o JOIN commerce_stores s ON s.id = o.store_id
       WHERE o.status = 'PENDING_ACCEPTANCE'
         AND o.placed_at <= ${now}::timestamp - make_interval(mins => s.attention_alert_minutes)
      ON CONFLICT (dedupe_key) DO NOTHING`;
    const expiring = await this.prisma.$executeRaw`
      INSERT INTO commerce_store_alerts (id, business_id, store_id, order_id, kind, dedupe_key, message, test, created_at)
      SELECT gen_random_uuid(), o.business_id, o.store_id, o.id, 'EXPIRING_SOON', o.id || ':EXPIRING_SOON',
             CASE WHEN o.test THEN 'Prueba · ' ELSE '' END || 'El pedido #' || o.number || ' vence en menos de ${Prisma.raw(String(EXPIRING_SOON_MINUTES))} min si nadie lo acepta',
             o.test, ${now}
        FROM commerce_orders o
       WHERE o.status IN ('PENDING_ACCEPTANCE', 'PENDING_PAYMENT')
         AND o.payment_status IN ('PENDING', 'FAILED')
         AND o.expires_at IS NOT NULL
         AND o.expires_at > ${now}
         AND o.expires_at <= ${now}::timestamp + make_interval(mins => ${EXPIRING_SOON_MINUTES})
      ON CONFLICT (dedupe_key) DO NOTHING`;
    return { attention, expiring };
  }

  // ── Panel ──

  async list(
    businessId: string,
    opts: { afterSeq?: number; limit?: number; open?: boolean } = {},
  ) {
    const rows = await this.prisma.commerceStoreAlert.findMany({
      where: {
        businessId,
        ...(opts.afterSeq !== undefined ? { seq: { gt: opts.afterSeq } } : {}),
        ...(opts.open ? { handledAt: null } : {}),
      },
      orderBy: { seq: opts.afterSeq !== undefined ? 'asc' : 'desc' },
      take: opts.limit ?? 50,
      include: { order: { select: { status: true } } },
    });
    return rows.map(alertView);
  }

  async summary(businessId: string) {
    const [unread, open, last] = await Promise.all([
      this.prisma.commerceStoreAlert.count({
        where: { businessId, readAt: null, handledAt: null },
      }),
      this.prisma.commerceStoreAlert.count({
        where: { businessId, handledAt: null },
      }),
      this.prisma.commerceStoreAlert.findFirst({
        where: { businessId },
        orderBy: { seq: 'desc' },
        select: { seq: true },
      }),
    ]);
    return { unread, open, lastSeq: last?.seq ?? 0 };
  }

  async markRead(
    businessId: string,
    userId: string,
    ids: string[] | 'all',
    at = new Date(),
  ) {
    const result = await this.prisma.commerceStoreAlert.updateMany({
      where: {
        businessId,
        readAt: null,
        ...(ids === 'all' ? {} : { id: { in: ids } }),
      },
      data: { readAt: at, readById: userId },
    });
    return { read: result.count };
  }
}

export function alertView(a: {
  id: string;
  seq: number;
  orderId: string | null;
  kind: string;
  message: string;
  test: boolean;
  createdAt: Date;
  readAt: Date | null;
  handledAt: Date | null;
}) {
  return {
    id: a.id,
    seq: a.seq,
    orderId: a.orderId,
    kind: a.kind,
    message: a.message,
    test: a.test,
    createdAt: a.createdAt.toISOString(),
    /** NEW (sin ver) → READ (vista) → HANDLED (resuelta). */
    state: a.handledAt ? 'HANDLED' : a.readAt ? 'READ' : 'NEW',
    sound: (SOUND_ALERTS as readonly string[]).includes(a.kind) && !a.handledAt,
  };
}
