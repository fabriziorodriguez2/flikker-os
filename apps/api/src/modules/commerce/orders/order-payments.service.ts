import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma, type CommerceOrder } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { recordOrderEvent } from './order-events';
import { isFinal } from './order-state';
import {
  ONLINE_PAYMENT_PROVIDER,
  type OnlinePaymentProvider,
} from './payment-provider';

/** Resultado de un pago online, YA verificado con el proveedor (nunca el body de un webhook). */
export interface ProviderPaymentResult {
  orderId: string;
  providerPaymentId: string;
  status: 'APPROVED' | 'REJECTED' | 'IN_PROCESS';
  amount: string;
  currency: string;
}

export type ProviderPaymentOutcome =
  | 'DUPLICATE'
  | 'PAID'
  | 'PAID_AFTER_CLOSE'
  | 'DUPLICATE_PAYMENT'
  | 'AMOUNT_MISMATCH'
  | 'FAILED'
  | 'PROCESSING'
  | 'UNEXPECTED';

/**
 * C3.3 — Pagos online (camino único para el simulado ahora y Mercado Pago en
 * C4; docs/commerce-c3-design.md §7). Sin endpoint HTTP en C3.3.
 *
 * - Idempotente por `(proveedor, providerPaymentId)`: el mismo resultado
 *   repetido no hace nada.
 * - El pedido se bloquea (FOR UPDATE) y se compara monto y moneda: si no
 *   coinciden, no avanza y queda AMOUNT_MISMATCH.
 * - Un pago aprobado sobre un pedido vencido, cancelado o rechazado NUNCA lo
 *   revive: queda REFUND_PENDING con la alerta PAID_AFTER_CLOSE (conciliación).
 * - Un segundo pago aprobado sobre un pedido ya pagado: DUPLICATE_PAYMENT.
 */
@Injectable()
export class OrderPaymentsService {
  private readonly logger = new Logger(OrderPaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(ONLINE_PAYMENT_PROVIDER)
    private readonly provider: OnlinePaymentProvider | null = null,
  ) {}

  async applyProviderResult(
    result: ProviderPaymentResult,
    now = new Date(),
  ): Promise<ProviderPaymentOutcome> {
    if (!this.provider) {
      throw new Error('No hay un proveedor de pago online activo.');
    }
    const provider =
      this.provider.key === 'SIMULATED' ? 'SIMULATED' : 'MERCADOPAGO';
    const mapped =
      result.status === 'APPROVED'
        ? 'PAID'
        : result.status === 'REJECTED'
          ? 'FAILED'
          : 'PROCESSING';

    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<CommerceOrder[]>`
        SELECT id FROM commerce_orders WHERE id = ${result.orderId} FOR UPDATE`;
      if (rows.length === 0) return 'UNEXPECTED';
      const order = await tx.commerceOrder.findUniqueOrThrow({
        where: { id: result.orderId },
      });

      // Idempotencia por id del proveedor.
      const existing = await tx.commercePayment.findUnique({
        where: {
          provider_providerPaymentId: {
            provider,
            providerPaymentId: result.providerPaymentId,
          },
        },
      });
      if (existing && existing.status === mapped) return 'DUPLICATE';
      if (existing && existing.status === 'PAID') return 'DUPLICATE'; // nunca retrocede

      const amountOk =
        new Prisma.Decimal(result.amount).equals(order.total) &&
        result.currency === order.currency;
      const payment = existing
        ? await tx.commercePayment.update({
            where: { id: existing.id },
            data: {
              status: mapped,
              rawStatus: result.status,
              amount: result.amount,
              currency: result.currency,
            },
          })
        : await tx.commercePayment.create({
            data: {
              businessId: order.businessId,
              orderId: order.id,
              provider,
              providerPaymentId: result.providerPaymentId,
              status: mapped,
              rawStatus: result.status,
              amount: result.amount,
              currency: result.currency,
            },
          });
      // El intento pendiente que se creó con el pedido (sin id del proveedor) queda reemplazado.
      await tx.commercePayment.deleteMany({
        where: {
          orderId: order.id,
          provider,
          providerPaymentId: null,
          status: 'PENDING',
        },
      });

      const event = async (
        type: Parameters<typeof recordOrderEvent>[2]['type'],
        after: CommerceOrder,
        extra: Partial<Parameters<typeof recordOrderEvent>[2]> = {},
      ) =>
        recordOrderEvent(
          tx,
          after,
          {
            type,
            actorType: 'PROVIDER',
            metadata: {
              paymentId: payment.id,
              provider,
              amount: result.amount,
            },
            dedupeSuffix: payment.id,
            ...extra,
          },
          now,
        );
      const update = (data: Prisma.CommerceOrderUpdateInput) =>
        tx.commerceOrder.update({
          where: { id: order.id },
          data: { ...data, version: { increment: 1 } },
        });

      if (mapped === 'PAID' && !amountOk) {
        const after = await update({ needsAttention: 'AMOUNT_MISMATCH' });
        await event('payment_mismatch', after, { reason: 'AMOUNT_MISMATCH' });
        this.logger.warn(
          `Pago con monto distinto orderId=${order.id} paymentId=${payment.id}`,
        );
        return 'AMOUNT_MISMATCH';
      }

      if (mapped === 'PAID') {
        if (
          order.paymentStatus === 'PAID' ||
          order.paymentStatus === 'REFUND_PENDING' ||
          order.paymentStatus === 'REFUNDED'
        ) {
          const after = await update({ needsAttention: 'DUPLICATE_PAYMENT' });
          await event('refund_required', after, {
            reason: 'DUPLICATE_PAYMENT',
          });
          return 'DUPLICATE_PAYMENT';
        }
        if (isFinal(order.status)) {
          // Pago tardío: el pedido NO revive. Conciliación con devolución.
          const after = await update({
            paymentStatus: 'REFUND_PENDING',
            paidAt: now,
            needsAttention: 'PAID_AFTER_CLOSE',
          });
          await event('payment_confirmed', after, {
            paymentFrom: order.paymentStatus,
            paymentTo: 'PAID',
          });
          await event('refund_required', after, {
            reason: 'PAID_AFTER_CLOSE',
            paymentFrom: 'PAID',
            paymentTo: 'REFUND_PENDING',
          });
          return 'PAID_AFTER_CLOSE';
        }
        if (order.status === 'PENDING_PAYMENT') {
          const store = await tx.commerceStore.findUniqueOrThrow({
            where: { id: order.storeId },
            select: { acceptanceTimeoutMinutes: true },
          });
          const expiresAt = new Date(
            now.getTime() + store.acceptanceTimeoutMinutes * 60_000,
          );
          const after = await update({
            status: 'PENDING_ACCEPTANCE',
            paymentStatus: 'PAID',
            paidAt: now,
            // Un pedido cobrado no vence: este plazo solo dispara la alerta PAID_UNANSWERED.
            expiresAt,
          });
          await tx.commerceStockReservation.updateMany({
            where: { orderId: order.id, status: 'ACTIVE' },
            data: { expiresAt },
          });
          await event('payment_confirmed', after, {
            fromStatus: 'PENDING_PAYMENT',
            toStatus: 'PENDING_ACCEPTANCE',
            paymentFrom: order.paymentStatus,
            paymentTo: 'PAID',
          });
          return 'PAID';
        }
        // Pago online sobre un pedido que no lo esperaba (p. ej. en efectivo).
        const after = await update({ needsAttention: 'UNEXPECTED_PAYMENT' });
        await event('refund_required', after, { reason: 'UNEXPECTED_PAYMENT' });
        return 'UNEXPECTED';
      }

      if (mapped === 'FAILED') {
        if (
          order.status === 'PENDING_PAYMENT' &&
          order.paymentStatus !== 'PAID'
        ) {
          const after = await update({ paymentStatus: 'FAILED' });
          await event('payment_failed', after, {
            paymentFrom: order.paymentStatus,
            paymentTo: 'FAILED',
          });
        }
        return 'FAILED';
      }

      if (
        order.status === 'PENDING_PAYMENT' &&
        order.paymentStatus === 'PENDING'
      ) {
        const after = await update({ paymentStatus: 'PROCESSING' });
        await event('payment_processing', after, {
          paymentFrom: 'PENDING',
          paymentTo: 'PROCESSING',
        });
      }
      return 'PROCESSING';
    });
  }
}
