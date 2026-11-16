import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CommerceNotification } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { commerceStoreDomain } from '../commerce.service';
import { trackingToken } from '../orders/tracking-token';
import {
  COMMERCE_MAILER,
  TransientMailError,
  type CommerceMailer,
} from './commerce-mailer';
import { renderMail, type MailTemplate } from './commerce-mail-templates';
import { OrderAlertsService } from './order-alerts.service';
import { backoffSeconds } from './order-outbox.processor';

export const NOTIFICATION_MAX_ATTEMPTS = 6;
const LEASE_SECONDS = 120;

/** URL del seguimiento en la tienda (`{sub}.flikker.uy/pedido/{token}`). */
export function trackingUrl(
  subdomain: string,
  token: string,
  env = process.env,
): string {
  const base = env.COMMERCE_TRACKING_BASE_URL?.replace(/\/$/, '');
  return base
    ? `${base}/${subdomain}/pedido/${token}`
    : `https://${subdomain}.${commerceStoreDomain()}/pedido/${token}`;
}

/**
 * C3.4 — Envía los avisos al comprador que dejó el procesador del outbox.
 * Mismo esquema de concurrencia (SKIP LOCKED + arrendamiento en la base).
 *
 * Dos envíos iguales: la fila es única por evento y canal; el estado se
 * cambia con escrituras condicionales; y el proveedor recibe el id de la
 * notificación como clave de idempotencia, para el caso borde de un corte
 * entre "el proveedor aceptó" y "se guardó SENT".
 *
 * Proveedor caído: reintento con backoff. Agotados los intentos (o un
 * rechazo definitivo): DEAD + alerta "No pudimos avisarle al comprador".
 */
@Injectable()
export class OrderNotificationsSender {
  private readonly logger = new Logger(OrderNotificationsSender.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly alerts: OrderAlertsService,
    @Inject(COMMERCE_MAILER) private readonly mailer: CommerceMailer,
  ) {}

  async claim(worker: string, limit = 20, now = new Date()) {
    return this.prisma.$queryRaw<{ id: string; attempts: number }[]>`
      UPDATE commerce_notifications n
         SET status = 'SENDING', locked_by = ${worker},
             locked_until = ${now}::timestamp + make_interval(secs => ${LEASE_SECONDS}),
             attempts = n.attempts + 1, updated_at = ${now}
       WHERE n.id IN (
         SELECT id FROM commerce_notifications
          WHERE (status IN ('PENDING', 'FAILED') AND next_attempt_at <= ${now})
             OR (status = 'SENDING' AND locked_until < ${now})
          ORDER BY created_at
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED)
      RETURNING n.id, n.attempts`;
  }

  async sendOnce(worker: string, limit = 20, now = new Date()) {
    const batch = await this.claim(worker, limit, now);
    let sent = 0;
    let failed = 0;
    for (const { id } of batch) {
      const n = await this.prisma.commerceNotification.findUniqueOrThrow({
        where: { id },
      });
      try {
        const message = await this.compose(n);
        if (!message) {
          await this.finish(
            n,
            worker,
            { status: 'SKIPPED', skipReason: 'NO_LONGER_APPLIES' },
            now,
          );
          continue;
        }
        const result = await this.mailer.send({
          ...message,
          idempotencyKey: n.id,
        });
        await this.finish(
          n,
          worker,
          {
            status: 'SENT',
            sentAt: now,
            provider: result.provider,
            providerMessageId: result.providerMessageId,
            errorClass: null,
          },
          now,
        );
        sent++;
      } catch (error) {
        failed++;
        const transient = error instanceof TransientMailError;
        const errorClass = transient ? error.errorClass : 'PROVIDER_REJECTED';
        const dead = !transient || n.attempts >= NOTIFICATION_MAX_ATTEMPTS;
        await this.finish(
          n,
          worker,
          {
            status: dead ? 'DEAD' : 'FAILED',
            errorClass,
            nextAttemptAt: new Date(
              now.getTime() + backoffSeconds(n.attempts) * 1000,
            ),
          },
          now,
        );
        this.logger.warn(
          `Aviso ${n.id} (${n.template}, pedido ${n.orderId}) falló: ${errorClass}, intento ${n.attempts}${dead ? ' → DEAD' : ''}`,
        );
        if (dead) {
          const order = await this.prisma.commerceOrder.findUnique({
            where: { id: n.orderId },
            select: { storeId: true, number: true, test: true },
          });
          if (order) {
            await this.alerts.raise(
              this.prisma,
              {
                businessId: n.businessId,
                storeId: order.storeId,
                orderId: n.orderId,
                kind: 'NOTIFICATION_FAILED',
                dedupeKey: `${n.id}:NOTIFICATION_FAILED`,
                message: `No pudimos avisarle por email al comprador del pedido #${order.number} (${n.template === 'ORDER_CONFIRMATION' ? 'confirmación' : 'actualización'}). El seguimiento web sigue funcionando.`,
                test: order.test,
              },
              now,
            );
          }
        }
      }
    }
    return { claimed: batch.length, sent, failed };
  }

  private async finish(
    n: CommerceNotification,
    worker: string,
    data: Partial<
      Pick<
        CommerceNotification,
        | 'status'
        | 'skipReason'
        | 'sentAt'
        | 'provider'
        | 'providerMessageId'
        | 'errorClass'
        | 'nextAttemptAt'
      >
    >,
    now: Date,
  ) {
    await this.prisma.commerceNotification.updateMany({
      where: { id: n.id, lockedBy: worker, status: 'SENDING' },
      data: { ...data, lockedUntil: null, updatedAt: now },
    });
  }

  /** El email se arma al enviar: el enlace se deriva (no está guardado). */
  private async compose(n: CommerceNotification) {
    const order = await this.prisma.commerceOrder.findUnique({
      where: { id: n.orderId },
      include: {
        store: { select: { subdomain: true, publicName: true, phone: true } },
        business: { select: { name: true } },
      },
    });
    if (
      !order ||
      order.test ||
      !order.buyerEmail ||
      !order.store.subdomain ||
      order.piiAnonymizedAt
    )
      return null;
    const outbox = n.outboxId
      ? await this.prisma.commerceOrderOutbox.findUnique({
          where: { id: n.outboxId },
          select: { type: true, payload: true },
        })
      : null;
    const meta =
      (outbox?.payload as {
        meta?: { requestType?: string; receiptNumber?: string };
        reason?: string;
      } | null) ?? null;
    const token = trackingToken(order.id, order.trackingTokenVersion);
    const mail = renderMail(
      n.template as MailTemplate,
      {
        storeName: order.store.publicName?.trim() || order.business.name,
        storePhone: order.store.phone,
        number: order.number,
        total: order.total.toFixed(2),
        currency: order.currency,
        fulfillment: order.fulfillment,
        paymentStatus: order.paymentStatus,
        trackingUrl: trackingUrl(order.store.subdomain, token),
        request: meta?.meta?.requestType
          ? {
              type: meta.meta.requestType,
              receiptNumber: meta.meta.receiptNumber ?? '',
              decision: meta.reason ?? null,
            }
          : null,
      },
      outbox ? { type: outbox.type } : undefined,
    );
    return { to: order.buyerEmail, ...mail };
  }
}
