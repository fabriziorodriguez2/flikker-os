import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

/** Un evento esperando más que esto = el sistema de avisos está atrasado. */
export const LAG_THRESHOLD_SECONDS = 120;

/**
 * C3.4 — Observabilidad de pedidos y avisos. Por negocio (panel: dueño y
 * administradores) o global (administradores de Flikker). Solo conteos e
 * ids: ningún dato personal.
 */
@Injectable()
export class CommerceOpsService {
  constructor(private readonly prisma: PrismaService) {}

  async snapshot(businessId?: string, now = new Date()) {
    const scope = businessId
      ? Prisma.sql`AND business_id = ${businessId}`
      : Prisma.empty;
    const since = new Date(now.getTime() - 86_400_000);

    const [outbox] = await this.prisma.$queryRaw<
      {
        pending: bigint;
        processing: bigint;
        failed: bigint;
        dead: bigint;
        reprocessed: bigint;
        oldest: Date | null;
      }[]
    >`
      SELECT count(*) FILTER (WHERE status = 'PENDING') AS pending,
             count(*) FILTER (WHERE status = 'PROCESSING') AS processing,
             count(*) FILTER (WHERE status = 'FAILED') AS failed,
             count(*) FILTER (WHERE status = 'DEAD') AS dead,
             count(*) FILTER (WHERE attempts > 1 OR requeued_count > 0) AS reprocessed,
             min(created_at) FILTER (WHERE status IN ('PENDING', 'FAILED', 'PROCESSING')) AS oldest
        FROM commerce_order_outbox WHERE true ${scope}`;
    const notifications = await this.prisma.$queryRaw<
      { status: string; n: bigint }[]
    >`
      SELECT status::text, count(*) AS n FROM commerce_notifications
       WHERE created_at >= ${since} ${scope}
       GROUP BY status`;
    const [orders] = await this.prisma.$queryRaw<
      { attention: bigint; expired: bigint; waiting: bigint }[]
    >`
      SELECT count(*) FILTER (WHERE needs_attention IS NOT NULL AND NOT test) AS attention,
             count(*) FILTER (WHERE status = 'EXPIRED' AND expired_at >= ${since} AND NOT test) AS expired,
             count(*) FILTER (WHERE status = 'PENDING_ACCEPTANCE' AND NOT test) AS waiting
        FROM commerce_orders WHERE true ${scope}`;
    const [alerts] = await this.prisma.$queryRaw<{ open: bigint }[]>`
      SELECT count(*) FILTER (WHERE handled_at IS NULL) AS open FROM commerce_store_alerts WHERE true ${scope}`;

    const oldestSeconds = outbox.oldest
      ? Math.max(
          0,
          Math.round((now.getTime() - outbox.oldest.getTime()) / 1000),
        )
      : 0;
    const byStatus = Object.fromEntries(
      notifications.map((r) => [r.status, Number(r.n)]),
    );
    return {
      generatedAt: now.toISOString(),
      outbox: {
        pending: Number(outbox.pending) + Number(outbox.failed),
        processing: Number(outbox.processing),
        dead: Number(outbox.dead),
        reprocessed: Number(outbox.reprocessed),
        oldestPendingSeconds: oldestSeconds,
        lagging: oldestSeconds > LAG_THRESHOLD_SECONDS,
      },
      notifications24h: {
        sent: byStatus.SENT ?? 0,
        failed: byStatus.FAILED ?? 0,
        dead: byStatus.DEAD ?? 0,
        skipped: byStatus.SKIPPED ?? 0,
        pending: (byStatus.PENDING ?? 0) + (byStatus.SENDING ?? 0),
      },
      // Pedidos reales (los de prueba no cuentan como operación del comercio).
      orders: {
        needingIntervention: Number(orders.attention),
        expired24h: Number(orders.expired),
        waitingAcceptance: Number(orders.waiting),
      },
      alertsOpen: Number(alerts.open),
    };
  }

  /** Eventos que requieren intervención (DEAD), sin payload. */
  async deadEvents(businessId?: string) {
    return this.prisma.commerceOrderOutbox.findMany({
      where: { status: 'DEAD', ...(businessId ? { businessId } : {}) },
      select: {
        id: true,
        businessId: true,
        orderId: true,
        type: true,
        attempts: true,
        lastError: true,
        createdAt: true,
        requeuedCount: true,
      },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
  }
}
