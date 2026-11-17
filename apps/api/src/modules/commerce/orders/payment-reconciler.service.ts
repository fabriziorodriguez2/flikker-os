import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash } from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { recordOrderEvent } from './order-events';
import {
  OrderPaymentsService,
  type ProviderPaymentOutcome,
} from './order-payments.service';
import {
  ONLINE_PAYMENT_PROVIDER,
  ProviderUnavailableError,
  type OnlinePaymentProvider,
  type ProviderPaymentState,
} from './payment-provider';

/** Un pago online sin resultado se consulta recién después de esto (el aviso suele llegar antes). */
export const RECONCILE_AFTER_SECONDS = 120;
/** Después de tantas consultas sin resolverse, queda para intervención. */
export const RECONCILE_MAX_ATTEMPTS = 12;

export type NoticeOutcome =
  | ProviderPaymentOutcome
  | 'DUPLICATE_NOTICE'
  | 'UNKNOWN'
  | 'PROVIDER_UNAVAILABLE'
  | 'NO_PROVIDER';

/** 1, 2, 4… hasta 60 min entre consultas al proveedor. */
export const recheckMinutes = (attempt: number) =>
  Math.min(60, 2 ** Math.max(0, attempt - 1));

/**
 * C3.5 — Conciliación de pagos online (camino de C4 con Mercado Pago).
 *
 * Reglas:
 *  - Nunca se confía en un aviso (webhook): se registra (una vez, por id del
 *    evento) y se CONSULTA al proveedor. Lo que el proveedor diga se aplica
 *    con `OrderPaymentsService.applyProviderResult`, que es idempotente y
 *    nunca reactiva un pedido vencido o cancelado (pago tardío = devolución
 *    pendiente + alerta).
 *  - Un pago que queda "en proceso" o desconocido se vuelve a consultar con
 *    espera creciente; si el proveedor está caído, se reintenta después.
 *  - Una respuesta ambigua (estado desconocido, pedido que no coincide) no
 *    avanza nada: marca el pedido para revisión, una sola vez.
 *  - Todo lo pendiente vive en la base: un reinicio no pierde consultas.
 */
@Injectable()
export class PaymentReconcilerService {
  private readonly logger = new Logger(PaymentReconcilerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: OrderPaymentsService,
    @Optional()
    @Inject(ONLINE_PAYMENT_PROVIDER)
    private readonly provider: OnlinePaymentProvider | null = null,
  ) {}

  private get providerKey() {
    return this.provider?.key === 'MERCADOPAGO'
      ? ('MERCADOPAGO' as const)
      : ('SIMULATED' as const);
  }

  /** Inicia el cobro online de un pedido PENDING_PAYMENT (en C4 devuelve la URL de pago). */
  async startOnlinePayment(orderId: string) {
    if (!this.provider) throw new Error('NO_PROVIDER');
    const order = await this.prisma.commerceOrder.findUniqueOrThrow({
      where: { id: orderId },
    });
    const created = await this.provider.createPayment({
      orderId: order.id,
      amount: order.total.toFixed(2),
      currency: order.currency,
      idempotencyKey: `order:${order.id}`,
    });
    // El intento creado con el pedido toma el id del proveedor (una sola vez).
    await this.prisma.commercePayment.updateMany({
      where: {
        orderId: order.id,
        provider: this.providerKey,
        providerPaymentId: null,
      },
      data: {
        providerPaymentId: created.providerPaymentId,
        nextCheckAt: new Date(Date.now() + RECONCILE_AFTER_SECONDS * 1000),
      },
    });
    return created;
  }

  /**
   * Aviso del proveedor (webhook). Firma ya verificada por quien llama (C4).
   * Se guarda antes de procesar; repetido → no hace nada.
   */
  async handleNotice(
    input: { eventId: string; providerPaymentId: string; rawBody: string },
    now = new Date(),
  ): Promise<NoticeOutcome> {
    if (!this.provider) return 'NO_PROVIDER';
    const inserted = await this.prisma.$executeRaw`
      INSERT INTO commerce_payment_events (id, provider, provider_event_id, provider_payment_id, payload_hash, received_at)
      VALUES (gen_random_uuid(), ${this.providerKey}::"CommercePaymentProvider", ${input.eventId}, ${input.providerPaymentId},
              ${createHash('sha256').update(input.rawBody).digest('hex')}, ${now})
      ON CONFLICT (provider, provider_event_id) DO NOTHING`;
    if (inserted === 0) {
      const previous = await this.prisma.commercePaymentEvent.findUnique({
        where: {
          provider_providerEventId: {
            provider: this.providerKey,
            providerEventId: input.eventId,
          },
        },
      });
      // Repetido y ya procesado: nada que hacer. Si quedó sin procesar (proveedor caído), se reintenta.
      if (previous?.processedAt) return 'DUPLICATE_NOTICE';
    }
    const outcome = await this.check(input.providerPaymentId, now);
    if (outcome !== 'PROVIDER_UNAVAILABLE') {
      await this.prisma.commercePaymentEvent.updateMany({
        where: {
          provider: this.providerKey,
          providerEventId: input.eventId,
          processedAt: null,
        },
        data: { processedAt: now, result: outcome },
      });
    } else {
      await this.prisma.commercePaymentEvent.updateMany({
        where: { provider: this.providerKey, providerEventId: input.eventId },
        data: { result: outcome },
      });
    }
    return outcome;
  }

  /** Barrido: pagos sin resultado y avisos que quedaron sin procesar. */
  async reconcile(now = new Date(), limit = 50) {
    if (!this.provider)
      return { checked: 0, outcomes: {} as Record<string, number> };
    const due = await this.prisma.commercePayment.findMany({
      where: {
        provider: this.providerKey,
        providerPaymentId: { not: null },
        status: { in: ['PENDING', 'PROCESSING'] },
        createdAt: {
          lte: new Date(now.getTime() - RECONCILE_AFTER_SECONDS * 1000),
        },
        OR: [{ nextCheckAt: null }, { nextCheckAt: { lte: now } }],
      },
      select: { providerPaymentId: true },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    const outcomes: Record<string, number> = {};
    for (const p of due) {
      const outcome = await this.check(p.providerPaymentId!, now);
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    }
    // Avisos recibidos con el proveedor caído: se reprocesan.
    const stale = await this.prisma.commercePaymentEvent.findMany({
      where: {
        provider: this.providerKey,
        processedAt: null,
        receivedAt: { lte: new Date(now.getTime() - 60_000) },
      },
      take: limit,
    });
    for (const e of stale) {
      if (!e.providerPaymentId) continue;
      const outcome = await this.check(e.providerPaymentId, now);
      if (outcome !== 'PROVIDER_UNAVAILABLE') {
        await this.prisma.commercePaymentEvent.updateMany({
          where: { id: e.id, processedAt: null },
          data: { processedAt: now, result: outcome },
        });
      }
    }
    return { checked: due.length, outcomes };
  }

  /** Consulta al proveedor un pago y aplica lo que diga. */
  async check(
    providerPaymentId: string,
    now = new Date(),
  ): Promise<NoticeOutcome> {
    if (!this.provider) return 'NO_PROVIDER';
    const payment = await this.prisma.commercePayment.findUnique({
      where: {
        provider_providerPaymentId: {
          provider: this.providerKey,
          providerPaymentId,
        },
      },
    });
    let state: ProviderPaymentState;
    try {
      state = await this.provider.getPayment(providerPaymentId);
    } catch (error) {
      if (!(error instanceof ProviderUnavailableError)) throw error;
      if (payment)
        await this.scheduleRecheck(payment.id, payment.checkAttempts, now);
      this.logger.warn(
        `Proveedor de pagos sin respuesta (pago ${providerPaymentId}); se reintenta.`,
      );
      return 'PROVIDER_UNAVAILABLE';
    }
    const orderId = payment?.orderId ?? state.externalReference;
    // Ambiguo: el proveedor no sabe del pago, o lo asocia a otro pedido.
    if (
      state.status === 'UNKNOWN' ||
      !orderId ||
      (payment &&
        state.externalReference &&
        state.externalReference !== payment.orderId)
    ) {
      if (orderId) await this.flagUnknown(orderId, providerPaymentId, now);
      if (payment)
        await this.scheduleRecheck(payment.id, payment.checkAttempts, now);
      return 'UNKNOWN';
    }
    const outcome = await this.payments.applyProviderResult(
      {
        orderId,
        providerPaymentId,
        status: state.status,
        amount: state.amount,
        currency: state.currency,
      },
      now,
    );
    const after = await this.prisma.commercePayment.findUnique({
      where: {
        provider_providerPaymentId: {
          provider: this.providerKey,
          providerPaymentId,
        },
      },
    });
    if (after) {
      if (after.status === 'PROCESSING' || after.status === 'PENDING') {
        await this.scheduleRecheck(after.id, after.checkAttempts, now);
      } else {
        await this.prisma.commercePayment.update({
          where: { id: after.id },
          data: { lastCheckedAt: now, nextCheckAt: null },
        });
      }
    }
    return outcome;
  }

  private async scheduleRecheck(
    paymentId: string,
    attempts: number,
    now: Date,
  ) {
    const next = attempts + 1;
    await this.prisma.commercePayment.update({
      where: { id: paymentId },
      data: {
        lastCheckedAt: now,
        checkAttempts: next,
        nextCheckAt: new Date(now.getTime() + recheckMinutes(next) * 60_000),
      },
    });
    if (next === RECONCILE_MAX_ATTEMPTS) {
      const p = await this.prisma.commercePayment.findUniqueOrThrow({
        where: { id: paymentId },
      });
      await this.flagUnknown(
        p.orderId,
        p.providerPaymentId ?? '',
        now,
        'PAYMENT_STUCK',
      );
    }
  }

  /** Marca el pedido para revisión (una vez por motivo) sin tocar su estado ni su pago. */
  private async flagUnknown(
    orderId: string,
    providerPaymentId: string,
    now: Date,
    reason = 'PAYMENT_UNKNOWN',
  ) {
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.commerceOrder.updateMany({
        where: {
          id: orderId,
          OR: [{ needsAttention: null }, { needsAttention: { not: reason } }],
        },
        data: { needsAttention: reason, version: { increment: 1 } },
      });
      if (updated.count !== 1) return;
      const order = await tx.commerceOrder.findUniqueOrThrow({
        where: { id: orderId },
      });
      await recordOrderEvent(
        tx,
        order,
        {
          type: 'order_attention_required',
          actorType: 'SYSTEM',
          reason,
          metadata: { providerPaymentId },
          dedupeSuffix: reason,
        },
        now,
      );
    });
  }
}
