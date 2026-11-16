import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { recordOrderEvent } from './order-events';
import { canExpire, FINAL_STATUSES, PENDING_STATUSES } from './order-state';
import { releaseReservations } from './order-stock';

export interface SweepResult {
  expired: number;
  flaggedPaidUnanswered: number;
  reconciledReservations: number;
}

/**
 * C3.3 — Vencimientos (D3) y reconciliación de reservas. Cada paso es
 * idempotente y seguro ante ejecuciones simultáneas:
 *
 *  - Vence SOLO pedidos que esperan respuesta y no están cobrados ni en
 *    proceso de cobro (`canExpire`). La escritura es condicional por estado,
 *    versión y estado de pago: si el comercio acepta en el mismo instante,
 *    gana uno solo. Un pedido aceptado nunca vence.
 *  - Un pedido COBRADO sin respuesta no vence ni se cancela: queda marcado
 *    `PAID_UNANSWERED` (una sola vez) para que alguien gestione la plata.
 *  - Reserva ACTIVE de un pedido ya cerrado (no debería existir) → se libera
 *    y queda registrada como anomalía.
 *
 * Corre cada minuto con BullMQ (si hay Redis) y, siempre, antes de cada
 * pedido y de cada lectura de la bandeja, limitado a esa tienda: nunca
 * depende de un solo mecanismo.
 */
@Injectable()
export class OrderLifecycleService {
  private readonly logger = new Logger(OrderLifecycleService.name);

  constructor(private readonly prisma: PrismaService) {}

  async sweep(
    opts: { storeId?: string; now?: Date; limit?: number } = {},
  ): Promise<SweepResult> {
    const now = opts.now ?? new Date();
    const limit = opts.limit ?? 100;
    const scope = opts.storeId ? { storeId: opts.storeId } : {};

    const due = await this.prisma.commerceOrder.findMany({
      where: {
        ...scope,
        status: { in: [...PENDING_STATUSES] },
        paymentStatus: { in: ['PENDING', 'FAILED'] },
        expiresAt: { lte: now },
      },
      select: { id: true },
      orderBy: { expiresAt: 'asc' },
      take: limit,
    });
    let expired = 0;
    for (const { id } of due) {
      if (await this.expireOne(id, now)) expired++;
    }

    const paidWaiting = await this.prisma.commerceOrder.findMany({
      where: {
        ...scope,
        status: 'PENDING_ACCEPTANCE',
        paymentStatus: 'PAID',
        needsAttention: null,
        expiresAt: { lte: now },
      },
      select: { id: true },
      take: limit,
    });
    let flaggedPaidUnanswered = 0;
    for (const { id } of paidWaiting) {
      if (await this.flagPaidUnanswered(id, now)) flaggedPaidUnanswered++;
    }

    const reconciledReservations = await this.reconcileReservations(
      opts.storeId,
      now,
    );

    if (expired || flaggedPaidUnanswered || reconciledReservations) {
      this.logger.log(
        `Barrido de pedidos${opts.storeId ? ` (tienda ${opts.storeId})` : ''}: vencidos=${expired} cobrados-sin-respuesta=${flaggedPaidUnanswered} reservas-reconciliadas=${reconciledReservations}`,
      );
    }
    return { expired, flaggedPaidUnanswered, reconciledReservations };
  }

  /** Vence un pedido si (y solo si) todavía corresponde. true = lo venció esta llamada. */
  async expireOne(orderId: string, now = new Date()): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.commerceOrder.findUnique({
        where: { id: orderId },
      });
      if (
        !order ||
        !canExpire(order) ||
        !order.expiresAt ||
        order.expiresAt > now
      ) {
        return false;
      }
      const updated = await tx.commerceOrder.updateMany({
        where: {
          id: order.id,
          status: order.status,
          version: order.version,
          paymentStatus: { in: ['PENDING', 'FAILED'] },
          expiresAt: { lte: now },
        },
        data: {
          status: 'EXPIRED',
          paymentStatus: 'VOIDED',
          expiredAt: now,
          expiresAt: null,
          closedBy: 'SYSTEM',
          closeReason:
            order.status === 'PENDING_PAYMENT'
              ? 'PAYMENT_TIMEOUT'
              : 'NO_RESPONSE',
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) return false;
      const after = {
        ...order,
        status: 'EXPIRED' as const,
        paymentStatus: 'VOIDED' as const,
      };
      const stock = await releaseReservations(
        tx,
        order.id,
        'EXPIRED',
        ['ACTIVE'],
        now,
      );
      await recordOrderEvent(
        tx,
        after,
        {
          type: 'order_expired',
          actorType: 'SYSTEM',
          fromStatus: order.status,
          toStatus: 'EXPIRED',
          paymentFrom: order.paymentStatus,
          paymentTo: 'VOIDED',
          reason:
            after.status === 'EXPIRED' && order.status === 'PENDING_PAYMENT'
              ? 'PAYMENT_TIMEOUT'
              : 'NO_RESPONSE',
          metadata: { releasedUnits: stock.units },
        },
        now,
      );
      if (stock.released) {
        await recordOrderEvent(
          tx,
          after,
          {
            type: 'stock_released',
            actorType: 'SYSTEM',
            reason: 'EXPIRED',
            metadata: { reservations: stock.released, units: stock.units },
          },
          now,
        );
      }
      return true;
    });
  }

  private async flagPaidUnanswered(orderId: string, now: Date) {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.commerceOrder.updateMany({
        where: {
          id: orderId,
          status: 'PENDING_ACCEPTANCE',
          paymentStatus: 'PAID',
          needsAttention: null,
        },
        data: { needsAttention: 'PAID_UNANSWERED', version: { increment: 1 } },
      });
      if (updated.count !== 1) return false;
      const order = await tx.commerceOrder.findUniqueOrThrow({
        where: { id: orderId },
      });
      await recordOrderEvent(
        tx,
        order,
        {
          type: 'order_attention_required',
          actorType: 'SYSTEM',
          reason: 'PAID_UNANSWERED',
        },
        now,
      );
      return true;
    });
  }

  /** Invariante: ninguna reserva ACTIVE puede quedar en un pedido cerrado. */
  private async reconcileReservations(storeId: string | undefined, now: Date) {
    const finals = Prisma.join(
      FINAL_STATUSES.map((s) => Prisma.sql`${s}::"CommerceOrderStatus"`),
    );
    const orphans = await this.prisma.$queryRaw<{ order_id: string }[]>`
      SELECT DISTINCT r.order_id
        FROM commerce_stock_reservations r
        JOIN commerce_orders o ON o.id = r.order_id
       WHERE r.status = 'ACTIVE' AND o.status IN (${finals})
         ${storeId ? Prisma.sql`AND o.store_id = ${storeId}` : Prisma.empty}
       LIMIT 100`;
    let total = 0;
    for (const { order_id } of orphans) {
      await this.prisma.$transaction(async (tx) => {
        const stock = await releaseReservations(
          tx,
          order_id,
          'RECONCILED',
          ['ACTIVE'],
          now,
        );
        if (!stock.released) return;
        total += stock.released;
        const order = await tx.commerceOrder.findUniqueOrThrow({
          where: { id: order_id },
        });
        this.logger.warn(
          `Reserva activa en pedido cerrado (orderId=${order_id}): liberadas ${stock.units} unidades`,
        );
        await recordOrderEvent(
          tx,
          order,
          {
            type: 'stock_released',
            actorType: 'SYSTEM',
            reason: 'RECONCILED',
            metadata: {
              anomaly: 'ACTIVE_RESERVATION_ON_CLOSED_ORDER',
              units: stock.units,
            },
          },
          now,
        );
      });
    }
    return total;
  }
}
