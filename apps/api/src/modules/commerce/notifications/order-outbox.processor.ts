import { Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { hostname } from 'os';
import { Prisma, type CommerceOrderOutbox } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { scopeSql } from './claim-scope';
import { templateForEvent } from './commerce-mail-templates';
import { OrderAlertsService, type AlertKind } from './order-alerts.service';
import {
  CommerceLoyaltyService,
  LOYALTY_TRIGGER_EVENTS,
} from '../loyalty/commerce-loyalty.service';

export const OUTBOX_MAX_ATTEMPTS = 8;
export const OUTBOX_LEASE_SECONDS = 60;

/** 15 s, 30 s, 1 min, 2 min… hasta 1 h. */
export function backoffSeconds(attempt: number): number {
  return Math.min(3600, 15 * 2 ** Math.max(0, attempt - 1));
}

export const workerId = () =>
  `${hostname()}:${process.pid}:${randomBytes(3).toString('hex')}`;

interface OutboxPayload {
  number?: number;
  test?: boolean;
  fulfillment?: string;
  total?: string;
  currency?: string;
  reason?: string | null;
  meta?: {
    requestId?: string;
    requestType?: string;
    receiptNumber?: string;
  } | null;
}

const REQUEST_ALERT: Record<string, AlertKind> = {
  CANCELLATION: 'CANCELLATION_REQUEST',
  RETURN: 'RETURN_REQUEST',
  WITHDRAWAL: 'WITHDRAWAL_REQUEST',
  DELIVERY_ISSUE: 'DELIVERY_ISSUE',
};
const REQUEST_TEXT: Record<string, string> = {
  CANCELLATION: 'Solicitud de cancelación',
  RETURN: 'Solicitud de devolución',
  WITHDRAWAL: 'Arrepentimiento',
  DELIVERY_ISSUE: 'Problema con la entrega',
};
const ATTENTION_TEXT: Record<string, string> = {
  PAID_UNANSWERED: 'cobrado y sin responder',
  PAYMENT_UNKNOWN: 'el proveedor no confirma el pago',
  PAYMENT_STUCK: 'el pago sigue sin resolverse',
  AMOUNT_MISMATCH: 'el monto pagado no coincide',
  PAID_AFTER_CLOSE: 'pago recibido después de cerrar',
  DUPLICATE_PAYMENT: 'pago duplicado',
  UNEXPECTED_PAYMENT: 'pago inesperado',
};
/** Cuando el pedido sale de "esperando respuesta", estas alertas ya están resueltas. */
const WAITING_ALERTS: AlertKind[] = [
  'NEW_ORDER',
  'ATTENTION_DELAY',
  'EXPIRING_SOON',
];
const LEAVES_WAITING = new Set([
  'order_accepted',
  'order_rejected',
  'order_cancelled',
  'order_expired',
]);

/**
 * C3.4 — Procesador del outbox de pedidos (los eventos los escribe C3.3 en
 * la misma transacción que el cambio de estado: si la app se reinicia justo
 * después, el evento ya está guardado y se procesa en la próxima vuelta).
 *
 * Concurrencia entre instancias SIN locks en memoria: cada worker toma un
 * lote con `FOR UPDATE SKIP LOCKED` y le pone un arrendamiento
 * (`locked_until`). Si el worker muere, el arrendamiento vence y otro lo
 * retoma. Procesar es idempotente: alertas y notificaciones tienen
 * `dedupe_key` única, así que reprocesar un evento no duplica nada.
 *
 * Errores: reintento con backoff; al agotar los intentos queda DEAD
 * (dead-letter), visible en las métricas, y se puede reencolar.
 */
@Injectable()
export class OrderOutboxProcessor {
  private readonly logger = new Logger(OrderOutboxProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly alerts: OrderAlertsService,
    // C5.1 — Consumidor de fidelización. Opcional solo para módulos de test
    // que arman el procesador sin Flikker Pass; `OrdersModule` siempre lo provee.
    @Optional() private readonly loyalty?: CommerceLoyaltyService,
  ) {}

  async claim(
    worker: string,
    limit = 20,
    now = new Date(),
    businessIds?: string[],
  ): Promise<CommerceOrderOutbox[]> {
    return this.prisma.$queryRaw<CommerceOrderOutbox[]>`
      UPDATE commerce_order_outbox o
         SET status = 'PROCESSING', locked_by = ${worker},
             locked_until = ${now}::timestamp + make_interval(secs => ${OUTBOX_LEASE_SECONDS}),
             attempts = o.attempts + 1
       WHERE o.id IN (
         SELECT id FROM commerce_order_outbox
          WHERE ((status IN ('PENDING', 'FAILED') AND available_at <= ${now})
             OR (status = 'PROCESSING' AND locked_until < ${now}))
            ${scopeSql(businessIds)}
          ORDER BY created_at
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED)
      RETURNING o.id, o.business_id AS "businessId", o.order_id AS "orderId", o.type,
                o.dedupe_key AS "dedupeKey", o.payload, o.status, o.attempts,
                o.available_at AS "availableAt", o.created_at AS "createdAt",
                o.locked_by AS "lockedBy", o.locked_until AS "lockedUntil",
                o.requeued_count AS "requeuedCount", o.dispatched_at AS "dispatchedAt", o.seq,
                o.last_error AS "lastError"`;
  }

  /** Una vuelta: toma un lote y lo procesa. Devuelve cuántos despachó. */
  async processOnce(
    worker = workerId(),
    limit = 20,
    now = new Date(),
    businessIds?: string[],
  ) {
    const batch = await this.claim(worker, limit, now, businessIds);
    let dispatched = 0;
    let failed = 0;
    for (const event of batch) {
      try {
        // C5.1 — Fidelización ANTES de confirmar el evento, en su propia
        // transacción (relee el pedido; idempotente). Si falla, el evento
        // queda FAILED y se reintenta con el mismo backoff: el sello nunca
        // se pierde por un error transitorio ni se acredita dos veces.
        if (this.loyalty && LOYALTY_TRIGGER_EVENTS.has(event.type)) {
          await this.loyalty.reconcileOrder(
            event.orderId,
            `outbox:${event.type}:${event.id}`,
            now,
          );
        }
        await this.prisma.$transaction(async (tx) => {
          await this.handle(tx, event, now);
          const done = await tx.commerceOrderOutbox.updateMany({
            where: { id: event.id, lockedBy: worker, status: 'PROCESSING' },
            data: {
              status: 'DISPATCHED',
              dispatchedAt: now,
              lockedUntil: null,
              lastError: null,
            },
          });
          // Perdió el arrendamiento (otro worker lo retomó): no se confirma
          // nada de lo hecho; el otro worker lo procesa (idempotente).
          if (done.count !== 1) throw new LeaseLost();
        });
        dispatched++;
      } catch (error) {
        if (error instanceof LeaseLost) continue;
        failed++;
        const errorClass =
          (error as Error)?.name === 'Error'
            ? 'HANDLER_ERROR'
            : String((error as Error)?.name ?? 'HANDLER_ERROR');
        const dead = event.attempts >= OUTBOX_MAX_ATTEMPTS;
        await this.prisma.commerceOrderOutbox.updateMany({
          where: { id: event.id, lockedBy: worker },
          data: {
            status: dead ? 'DEAD' : 'FAILED',
            availableAt: new Date(
              now.getTime() + backoffSeconds(event.attempts) * 1000,
            ),
            lockedUntil: null,
            lastError: `${errorClass}: ${String((error as Error)?.message ?? '').slice(0, 200)}`,
          },
        });
        // Sin datos personales: id del evento y del pedido, nunca el payload.
        this.logger.warn(
          `Outbox ${event.id} (${event.type}, pedido ${event.orderId}) falló, intento ${event.attempts}${dead ? ' → DEAD' : ''}`,
        );
      }
    }
    return { claimed: batch.length, dispatched, failed };
  }

  /** Lo que produce cada evento: alertas del panel y avisos al comprador. */
  async handle(
    tx: Prisma.TransactionClient,
    event: CommerceOrderOutbox,
    now: Date,
  ) {
    const p = (event.payload ?? {}) as OutboxPayload;
    const order = await tx.commerceOrder.findUnique({
      where: { id: event.orderId },
      select: {
        id: true,
        businessId: true,
        storeId: true,
        number: true,
        test: true,
        buyerEmail: true,
        fulfillment: true,
        total: true,
        currency: true,
      },
    });
    if (!order) return; // pedido borrado (cascada): nada que avisar
    const prefix = order.test ? 'Prueba · ' : '';
    const base = {
      businessId: order.businessId,
      storeId: order.storeId,
      orderId: order.id,
      test: order.test,
    };
    const n = `#${order.number}`;

    // 1. Alertas del panel.
    switch (event.type) {
      case 'order_created':
        await this.alerts.raise(
          tx,
          {
            ...base,
            kind: 'NEW_ORDER',
            dedupeKey: `${order.id}:NEW_ORDER`,
            message: `${prefix}Nuevo pedido ${n} · ${order.fulfillment === 'PICKUP' ? 'retiro' : 'delivery'}`,
          },
          now,
        );
        break;
      case 'order_attention_required':
      case 'payment_mismatch':
        await this.alerts.raise(
          tx,
          {
            ...base,
            kind: 'PAYMENT_REVIEW',
            dedupeKey: `${event.dedupeKey}:PAYMENT_REVIEW`,
            message: `${prefix}Pago a revisar en el pedido ${n}: ${ATTENTION_TEXT[p.reason ?? ''] ?? 'revisalo'}`,
          },
          now,
        );
        break;
      case 'refund_required':
        await this.alerts.raise(
          tx,
          {
            ...base,
            kind: 'PAYMENT_REVIEW',
            dedupeKey: `${event.dedupeKey}:PAYMENT_REVIEW`,
            message: `${prefix}Devolución pendiente en el pedido ${n}`,
          },
          now,
        );
        break;
      case 'refund_completed':
        await this.alerts.handle(
          tx,
          { orderId: order.id, kinds: ['PAYMENT_REVIEW'] },
          now,
        );
        break;
      case 'request_opened': {
        const type = p.meta?.requestType ?? '';
        if (REQUEST_ALERT[type] && p.meta?.requestId) {
          await this.alerts.raise(
            tx,
            {
              ...base,
              kind: REQUEST_ALERT[type],
              dedupeKey: `${order.id}:REQ:${p.meta.requestId}`,
              message: `${prefix}${REQUEST_TEXT[type]} · pedido ${n} (${p.meta.receiptNumber ?? ''})`,
            },
            now,
          );
        }
        break;
      }
      case 'request_decided':
        if (p.meta?.requestId) {
          await this.alerts.handle(
            tx,
            {
              orderId: order.id,
              dedupeKey: `${order.id}:REQ:${p.meta.requestId}`,
            },
            now,
          );
        }
        break;
    }
    if (LEAVES_WAITING.has(event.type)) {
      await this.alerts.handle(
        tx,
        { orderId: order.id, kinds: WAITING_ALERTS },
        now,
      );
    }

    // 2. Aviso por email al comprador (transaccional). Nunca para pedidos de
    //    prueba ni sin email: queda SKIPPED, así se puede verificar.
    const template = templateForEvent(event.type);
    if (!template) return;
    if (
      event.type === 'refund_required' &&
      ['DUPLICATE_PAYMENT', 'UNEXPECTED_PAYMENT'].includes(p.reason ?? '')
    )
      return;
    const skipReason = order.test
      ? 'TEST_ORDER'
      : !order.buyerEmail
        ? 'NO_EMAIL'
        : null;
    await tx.$executeRaw`
      INSERT INTO commerce_notifications (id, business_id, order_id, outbox_id, event_seq, channel, template, dedupe_key, recipient_hash, status, skip_reason, attempts, next_attempt_at, created_at, updated_at)
      VALUES (gen_random_uuid(), ${order.businessId}, ${order.id}, ${event.id}, ${event.seq}, 'EMAIL', ${template},
              ${`${event.dedupeKey}:EMAIL:BUYER`},
              ${order.buyerEmail ? createHash('sha256').update(order.buyerEmail).digest('hex') : null},
              ${skipReason ? 'SKIPPED' : 'PENDING'}::"CommerceNotificationStatus", ${skipReason}, 0, ${now}, ${now}, ${now})
      ON CONFLICT (dedupe_key) DO NOTHING`;
  }

  /** Reencolar un evento DEAD (intervención manual, auditada por quien llama). */
  async requeue(outboxId: string, now = new Date()) {
    const r = await this.prisma.commerceOrderOutbox.updateMany({
      where: { id: outboxId, status: 'DEAD' },
      data: {
        status: 'PENDING',
        availableAt: now,
        attempts: 0,
        requeuedCount: { increment: 1 },
        lastError: null,
      },
    });
    return r.count === 1;
  }
}

class LeaseLost extends Error {
  constructor() {
    super('lease lost');
    this.name = 'LeaseLost';
  }
}
