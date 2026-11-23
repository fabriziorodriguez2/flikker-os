import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import {
  Prisma,
  type CommerceOrder,
  type CommerceOrderRequestType,
  type MembershipRole,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { recordOrderEvent, type OrderEventType } from './order-events';
import { OrderLifecycleService } from './order-lifecycle.service';
import {
  ACTION_RULES,
  availableActions,
  CASH_CONFIRMABLE,
  checkAction,
  checkCashConfirmation,
  closePayment,
  CLOSE_REASONS,
  deliveryStatus,
  FINAL_STATUSES,
  isCash,
  PAYMENT_LABELS,
  releasesStockOnClose,
  STATUS_LABELS,
  type StaffAction,
} from './order-state';
import { consumeReservations, releaseReservations } from './order-stock';
import type {
  ListOrdersQuery,
  OrderActionDto,
  RefundDoneDto,
  RequestDecisionDto,
  UpdateOrderSettingsDto,
} from './orders.dto';
import { loyaltySnapshotFor } from '../loyalty/loyalty-snapshot';

export interface Actor {
  userId: string;
  role: MembershipRole;
}

const VIEW_STATUSES = {
  new: ['PENDING_ACCEPTANCE', 'PENDING_PAYMENT'],
  active: ['ACCEPTED', 'PREPARING'],
  ready: [
    'READY_FOR_PICKUP',
    'READY_FOR_DELIVERY',
    'OUT_FOR_DELIVERY',
    'PICKED_UP',
    'DELIVERED',
  ],
  history: [...FINAL_STATUSES],
} as const;

/**
 * C3.3 — Commerce → Pedidos: bandeja, detalle y acciones del comercio.
 *
 * Toda consulta va por `{ id, businessId }` del negocio activo (TenantGuard):
 * un pedido de otro negocio responde 404, igual que uno inexistente.
 *
 * Cada acción es una escritura condicional por estado de origen y versión,
 * con su evento, su mensaje de outbox, el efecto sobre el stock y (si es
 * sensible) su AuditLog, todo en la misma transacción. Un doble clic devuelve
 * el pedido ya actualizado; un cambio de otra persona responde 409.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycle: OrderLifecycleService,
  ) {}

  private async storeOf(businessId: string) {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
      select: {
        id: true,
        acceptanceTimeoutMinutes: true,
        attentionAlertMinutes: true,
        operatorsCanConfirmCash: true,
        ordersPausedAt: true,
        ordersPausedUntil: true,
        ordersPausedReason: true,
        maxConcurrentOrders: true,
      },
    });
    if (!store) throw new NotFoundException('Este negocio no tiene tienda.');
    return store;
  }

  // ── Bandeja ────────────────────────────────────────────────────────────

  async list(
    businessId: string,
    actor: Actor,
    query: ListOrdersQuery,
    now = new Date(),
  ) {
    const store = await this.storeOf(businessId);
    // Sin depender de Redis: cada lectura de la bandeja vence lo que corresponda.
    await this.lifecycle.sweep({ storeId: store.id, now });

    const view = query.view ?? 'new';
    const where: Prisma.CommerceOrderWhereInput = {
      businessId,
      storeId: store.id,
    };
    if (view !== 'all') where.status = { in: [...VIEW_STATUSES[view]] };
    if (query.status && query.status in STATUS_LABELS) {
      where.status = query.status as CommerceOrder['status'];
    }
    if (query.fulfillment) where.fulfillment = query.fulfillment;
    const q = query.q?.trim().replace(/^#/, '');
    if (q) {
      where.OR = /^\d{1,9}$/.test(q)
        ? [{ number: Number(q) }]
        : [{ buyerName: { contains: q, mode: 'insensitive' } }];
    }
    if (query.cursor) {
      const at = new Date(query.cursor);
      if (!Number.isNaN(at.getTime())) {
        where.placedAt = view === 'new' ? { gt: at } : { lt: at };
      }
    }
    const limit = query.limit ?? 50;
    const rows = await this.prisma.commerceOrder.findMany({
      where,
      orderBy: { placedAt: view === 'new' ? 'asc' : 'desc' },
      take: limit + 1,
      include: { _count: { select: { items: true } } },
    });
    const page = rows.slice(0, limit);

    const counts = await this.prisma.commerceOrder.groupBy({
      by: ['status'],
      where: {
        businessId,
        storeId: store.id,
        status: {
          in: [
            ...VIEW_STATUSES.new,
            ...VIEW_STATUSES.active,
            ...VIEW_STATUSES.ready,
          ],
        },
      },
      _count: true,
    });
    const countOf = (statuses: readonly string[]) =>
      counts
        .filter((c) => statuses.includes(c.status))
        .reduce((n, c) => n + c._count, 0);
    const attention = await this.prisma.commerceOrder.count({
      where: { businessId, storeId: store.id, needsAttention: { not: null } },
    });

    return {
      orders: page.map((o) =>
        this.summaryView(o, store.attentionAlertMinutes, actor, now),
      ),
      nextCursor:
        rows.length > limit
          ? page[page.length - 1].placedAt.toISOString()
          : null,
      counts: {
        new: countOf(VIEW_STATUSES.new),
        active: countOf(VIEW_STATUSES.active),
        ready: countOf(VIEW_STATUSES.ready),
        attention,
      },
      settings: this.settingsView(store, now),
      serverTime: now.toISOString(),
    };
  }

  private summaryView(
    o: CommerceOrder & { _count: { items: number } },
    alertMinutes: number,
    actor: Actor,
    now: Date,
  ) {
    const waitingMs = now.getTime() - o.placedAt.getTime();
    const address = o.deliveryAddress as {
      neighborhood?: { name: string } | null;
    } | null;
    return {
      id: o.id,
      number: o.number,
      test: o.test,
      status: o.status,
      statusLabel: STATUS_LABELS[o.status],
      paymentStatus: o.paymentStatus,
      paymentLabel: PAYMENT_LABELS[o.paymentStatus],
      paymentMethod: o.paymentMethod,
      fulfillment: o.fulfillment,
      buyerName: o.buyerName,
      neighborhood: address?.neighborhood?.name ?? null,
      itemCount: o._count.items,
      total: o.total.toFixed(2),
      currency: o.currency,
      placedAt: o.placedAt.toISOString(),
      expiresAt: o.expiresAt?.toISOString() ?? null,
      estimatedReadyAt: o.estimatedReadyAt?.toISOString() ?? null,
      late:
        o.status === 'PENDING_ACCEPTANCE' && waitingMs >= alertMinutes * 60_000,
      needsAttention: o.needsAttention,
      version: o.version,
      primaryAction:
        availableActions(o, actor.role).find(
          (a) => a !== 'REJECT' && a !== 'CANCEL',
        ) ?? null,
    };
  }

  // ── Detalle ────────────────────────────────────────────────────────────

  async detail(
    businessId: string,
    orderId: string,
    actor: Actor,
    now = new Date(),
  ) {
    const order = await this.prisma.commerceOrder.findFirst({
      where: { id: orderId, businessId },
      include: {
        items: { orderBy: { position: 'asc' } },
        events: { orderBy: { createdAt: 'asc' } },
        payments: { orderBy: { createdAt: 'asc' } },
        reservations: true,
        requests: { orderBy: { createdAt: 'asc' } },
        store: {
          select: {
            attentionAlertMinutes: true,
            operatorsCanConfirmCash: true,
          },
        },
      },
    });
    if (!order) throw new NotFoundException('Pedido no encontrado.');
    const viewer = actor.role === 'VIEWER';
    const actions = availableActions(order, actor.role);
    const cash = checkCashConfirmation(
      order,
      actor.role,
      order.store.operatorsCanConfirmCash,
    );
    const actorIds = [
      ...new Set(
        [
          ...order.events.map((e) => e.actorUserId),
          order.paymentConfirmedById,
          order.refundedById,
          ...order.requests.map((r) => r.decidedById),
        ].filter((x): x is string => Boolean(x)),
      ),
    ];
    const people = actorIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, firstName: true, lastName: true },
        })
      : [];
    const nameOf = (id: string | null) => {
      const p = people.find((u) => u.id === id);
      return p ? `${p.firstName} ${p.lastName}`.trim() : null;
    };
    const reservedUnits = (status: string) =>
      order.reservations
        .filter((r) => r.status === status)
        .reduce((n, r) => n + r.quantity, 0);

    return {
      id: order.id,
      number: order.number,
      test: order.test,
      version: order.version,
      status: order.status,
      statusLabel: STATUS_LABELS[order.status],
      fulfillment: order.fulfillment,
      deliveryStatus: deliveryStatus(order),
      needsAttention: order.needsAttention,
      late:
        order.status === 'PENDING_ACCEPTANCE' &&
        now.getTime() - order.placedAt.getTime() >=
          order.store.attentionAlertMinutes * 60_000,
      buyer: {
        name: order.buyerName,
        phone: viewer ? maskPhone(order.buyerPhoneE164) : order.buyerPhoneE164,
        email: order.buyerEmail
          ? viewer
            ? maskEmail(order.buyerEmail)
            : order.buyerEmail
          : null,
        masked: viewer,
        guest: !order.customerId && !order.flikkerAccountId,
      },
      deliveryAddress: order.deliveryAddress,
      notes: order.buyerNotes,
      items: order.items.map((i) => ({
        id: i.id,
        productId: i.productId,
        productName: i.productName,
        variantName: i.variantName,
        sku: i.sku,
        options: i.options,
        unitPrice: i.unitPrice.toFixed(2),
        quantity: i.quantity,
        lineTotal: i.lineTotal.toFixed(2),
      })),
      totals: {
        subtotal: order.subtotal.toFixed(2),
        deliveryFee: order.deliveryFee.toFixed(2),
        discount: order.discountTotal.toFixed(2),
        total: order.total.toFixed(2),
        currency: order.currency,
      },
      payment: {
        status: order.paymentStatus,
        label: PAYMENT_LABELS[order.paymentStatus],
        method: order.paymentMethod,
        cash: isCash(order.paymentMethod),
        paidAt: order.paidAt?.toISOString() ?? null,
        confirmedBy: nameOf(order.paymentConfirmedById),
        refundedAt: order.refundedAt?.toISOString() ?? null,
        refundedBy: nameOf(order.refundedById),
        canConfirmCash: cash.ok,
        cashBlockedReason:
          cash.ok || cash.code === 'NOT_CASH' ? null : cash.message,
        canMarkRefunded:
          order.paymentStatus === 'REFUND_PENDING' &&
          (actor.role === 'OWNER' || actor.role === 'ADMIN'),
        attempts: order.payments.map((p) => ({
          id: p.id,
          provider: p.provider,
          status: p.status,
          amount: p.amount.toFixed(2),
          currency: p.currency,
          createdAt: p.createdAt.toISOString(),
        })),
      },
      stock: {
        reservedUnits: reservedUnits('ACTIVE'),
        consumedUnits: reservedUnits('CONSUMED'),
        releasedUnits: reservedUnits('RELEASED'),
      },
      store: order.storeSnapshot,
      withdrawal: order.withdrawal,
      termsVersion: order.termsVersion,
      promoConsent: order.promoConsent,
      times: {
        placedAt: order.placedAt.toISOString(),
        acceptedAt: order.acceptedAt?.toISOString() ?? null,
        preparingAt: order.preparingAt?.toISOString() ?? null,
        readyAt: order.readyAt?.toISOString() ?? null,
        outForDeliveryAt: order.outForDeliveryAt?.toISOString() ?? null,
        fulfilledAt: order.fulfilledAt?.toISOString() ?? null,
        completedAt: order.completedAt?.toISOString() ?? null,
        closedAt:
          (
            order.cancelledAt ??
            order.rejectedAt ??
            order.expiredAt
          )?.toISOString() ?? null,
        expiresAt: order.expiresAt?.toISOString() ?? null,
        estimatedReadyAt: order.estimatedReadyAt?.toISOString() ?? null,
      },
      close: order.closeReason
        ? {
            reason: order.closeReason,
            label:
              CLOSE_REASONS[order.closeReason as keyof typeof CLOSE_REASONS] ??
              (order.closeReason === 'NO_RESPONSE'
                ? 'Nadie respondió a tiempo'
                : order.closeReason === 'PAYMENT_TIMEOUT'
                  ? 'No se completó el pago a tiempo'
                  : order.closeReason),
            note: order.closeNote,
            by: order.closedBy,
          }
        : null,
      actions: actions.map((a) => ({
        action: a,
        label: ACTION_RULES[a].label,
        reasonRequired: ACTION_RULES[a].reasonRequired,
        enabled: checkAction(order, a, actor.role, 'x').ok,
        // Cancelar después de empezar a preparar pregunta por el stock.
        asksRestock:
          a === 'CANCEL' &&
          order.status !== 'ACCEPTED' &&
          order.reservations.length > 0,
      })),
      requests: order.requests.map((r) => ({
        id: r.id,
        type: r.type,
        status: r.status,
        receiptNumber: r.receiptNumber,
        buyerMessage: r.buyerMessage,
        outOfTerm: r.outOfTerm,
        storeResponse: r.storeResponse,
        legalBasis: r.legalBasis,
        decidedBy: nameOf(r.decidedById),
        decidedAt: r.decidedAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
        canDecide:
          r.status === 'OPEN' &&
          (actor.role === 'OWNER' || actor.role === 'ADMIN'),
      })),
      events: order.events.map((e) => ({
        id: e.id,
        type: e.type,
        fromStatus: e.fromStatus,
        toStatus: e.toStatus,
        paymentFrom: e.paymentFrom,
        paymentTo: e.paymentTo,
        actorType: e.actorType,
        actorName: nameOf(e.actorUserId),
        reason: e.reason,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }

  // ── Acciones operativas ────────────────────────────────────────────────

  async act(
    businessId: string,
    orderId: string,
    actor: Actor,
    dto: OrderActionDto,
  ) {
    const rule = ACTION_RULES[dto.action];
    await this.prisma.$transaction(async (tx) => {
      const order = await tx.commerceOrder.findFirst({
        where: { id: orderId, businessId },
      });
      if (!order) throw new NotFoundException('Pedido no encontrado.');
      if (order.status === rule.to) return; // doble clic: ya está hecho
      if (order.version !== dto.version) throw changed(order);
      const check = checkAction(order, dto.action, actor.role, dto.reason);
      if (!check.ok) {
        if (check.code === 'ROLE_FORBIDDEN')
          throw new ForbiddenException(check.message);
        if (check.code === 'INVALID_TRANSITION')
          throw changed(order, check.message);
        throw new UnprocessableEntityException({
          statusCode: 422,
          code: check.code,
          message: check.message,
        });
      }
      await this.applyStaffTransition(tx, order, dto.action, actor, {
        reason: dto.reason ?? null,
        note: dto.note?.trim() || null,
        restock: dto.restock === true,
      });
    });
    return this.detail(businessId, orderId, actor);
  }

  /**
   * La transición en sí (ya validada). Condicional por estado y versión: si
   * otra persona o el job de vencimientos ganó, no escribe nada y avisa.
   */
  private async applyStaffTransition(
    tx: Prisma.TransactionClient,
    order: CommerceOrder,
    action: StaffAction,
    actor: Actor,
    opts: { reason: string | null; note: string | null; restock: boolean },
  ) {
    const rule = ACTION_RULES[action];
    const now = new Date();
    const closing = action === 'REJECT' || action === 'CANCEL';
    const pay = closing ? closePayment(order.paymentStatus) : null;
    const data: Prisma.CommerceOrderUpdateManyMutationInput = {
      status: rule.to,
      version: { increment: 1 },
    };
    switch (action) {
      case 'ACCEPT':
        data.acceptedAt = now;
        data.expiresAt = null;
        if (order.needsAttention === 'PAID_UNANSWERED')
          data.needsAttention = null;
        break;
      case 'START_PREPARING':
        data.preparingAt = now;
        break;
      case 'MARK_READY':
      case 'MARK_READY_FOR_DELIVERY':
        data.readyAt = now;
        break;
      case 'DISPATCH':
        data.outForDeliveryAt = now;
        break;
      case 'MARK_PICKED_UP':
      case 'MARK_DELIVERED':
        data.fulfilledAt = now;
        break;
      case 'COMPLETE':
        data.completedAt = now;
        // C5.1 — Reglas de fidelización vigentes AL COMPLETAR, en la misma
        // transacción: cambiarlas después no altera este pedido.
        data.loyaltySnapshot = (await loyaltySnapshotFor(
          tx,
          order.businessId,
        )) as unknown as Prisma.InputJsonValue;
        break;
      case 'REJECT':
      case 'CANCEL':
        if (action === 'REJECT') data.rejectedAt = now;
        else data.cancelledAt = now;
        data.expiresAt = null;
        data.closeReason = opts.reason;
        data.closeNote = opts.note;
        data.closedBy = 'STAFF';
        data.paymentStatus = pay!.payment;
        if (pay!.refundRequired) data.needsAttention = 'REFUND_REQUIRED';
        break;
    }
    const updated = await tx.commerceOrder.updateMany({
      where: {
        id: order.id,
        businessId: order.businessId,
        status: order.status,
        version: order.version,
        ...(rule.requiresPaid ? { paymentStatus: 'PAID' } : {}),
      },
      data,
    });
    if (updated.count !== 1) {
      const current = await tx.commerceOrder.findUniqueOrThrow({
        where: { id: order.id },
      });
      if (current.status === rule.to) return;
      throw changed(current);
    }
    const after = {
      ...order,
      status: rule.to,
      paymentStatus: pay?.payment ?? order.paymentStatus,
    };

    let releasedUnits = 0;
    if (action === 'ACCEPT') {
      await consumeReservations(tx, order.id, now);
    }
    if (closing && releasesStockOnClose(order.status, opts.restock)) {
      const stock = await releaseReservations(
        tx,
        order.id,
        action === 'REJECT' ? 'REJECTED' : 'CANCELLED',
        ['ACTIVE', 'CONSUMED'],
        now,
      );
      releasedUnits = stock.units;
    }

    await recordOrderEvent(
      tx,
      after,
      {
        type: rule.event as OrderEventType,
        actorType: 'STAFF',
        actorUserId: actor.userId,
        fromStatus: order.status,
        toStatus: rule.to,
        paymentFrom:
          pay && pay.payment !== order.paymentStatus
            ? order.paymentStatus
            : null,
        paymentTo:
          pay && pay.payment !== order.paymentStatus ? pay.payment : null,
        reason: opts.reason,
        metadata: closing
          ? { releasedUnits, restockRequested: opts.restock }
          : action === 'COMPLETE'
            ? { localDay: await storeLocalDay(tx, order.storeId, now) }
            : undefined,
      },
      now,
    );
    if (releasedUnits) {
      await recordOrderEvent(
        tx,
        after,
        {
          type: 'stock_released',
          actorType: 'STAFF',
          actorUserId: actor.userId,
          reason: action,
          metadata: { units: releasedUnits },
        },
        now,
      );
    }
    if (pay?.refundRequired) {
      await recordOrderEvent(
        tx,
        after,
        {
          type: 'refund_required',
          actorType: 'SYSTEM',
          paymentFrom: order.paymentStatus,
          paymentTo: 'REFUND_PENDING',
          reason: action,
          metadata: {
            amount: order.total.toFixed(2),
            currency: order.currency,
          },
        },
        now,
      );
    }
    if (closing) {
      await tx.auditLog.create({
        data: {
          businessId: order.businessId,
          actorUserId: actor.userId,
          action:
            action === 'REJECT'
              ? 'COMMERCE_ORDER_REJECTED'
              : 'COMMERCE_ORDER_CANCELLED',
          entityType: 'CommerceOrder',
          entityId: order.id,
          metadata: {
            number: order.number,
            from: order.status,
            reason: opts.reason,
            paymentBefore: order.paymentStatus,
            paymentAfter: pay!.payment,
            refundRequired: pay!.refundRequired,
            releasedUnits,
          },
        },
      });
    }
  }

  // ── Pago en efectivo y devoluciones ────────────────────────────────────

  /**
   * "Cobrado": una persona autorizada confirma que recibió el efectivo (D1).
   * Una sola vez: la escritura es condicional por estado de pago, así que
   * dos clics (o dos personas) dejan un único registro y un único evento.
   */
  async confirmCash(businessId: string, orderId: string, actor: Actor) {
    await this.prisma.$transaction(async (tx) => {
      const order = await tx.commerceOrder.findFirst({
        where: { id: orderId, businessId },
        include: { store: { select: { operatorsCanConfirmCash: true } } },
      });
      if (!order) throw new NotFoundException('Pedido no encontrado.');
      const check = checkCashConfirmation(
        order,
        actor.role,
        order.store.operatorsCanConfirmCash,
      );
      if (!check.ok) {
        if (check.code === 'ALREADY_PAID') return;
        if (check.code === 'ROLE_FORBIDDEN')
          throw new ForbiddenException(check.message);
        throw new ConflictException({
          statusCode: 409,
          code: check.code,
          message: check.message,
        });
      }
      const now = new Date();
      const updated = await tx.commerceOrder.updateMany({
        where: {
          id: order.id,
          businessId,
          paymentStatus: 'PENDING',
          status: { in: [...CASH_CONFIRMABLE] },
        },
        data: {
          paymentStatus: 'PAID',
          paidAt: now,
          paymentConfirmedById: actor.userId,
          version: { increment: 1 },
          ...(order.needsAttention === 'PAID_UNANSWERED'
            ? { needsAttention: null }
            : {}),
        },
      });
      if (updated.count !== 1) {
        const current = await tx.commerceOrder.findUniqueOrThrow({
          where: { id: order.id },
        });
        if (current.paymentStatus === 'PAID') return;
        throw changed(current);
      }
      await tx.commercePayment.create({
        data: {
          businessId,
          orderId: order.id,
          provider: 'OFFLINE',
          status: 'PAID',
          amount: order.total,
          currency: order.currency,
          rawStatus: order.paymentMethod,
          confirmedById: actor.userId,
        },
      });
      await recordOrderEvent(
        tx,
        { ...order, paymentStatus: 'PAID' },
        {
          type: 'payment_confirmed',
          actorType: 'STAFF',
          actorUserId: actor.userId,
          paymentFrom: 'PENDING',
          paymentTo: 'PAID',
          metadata: {
            method: order.paymentMethod,
            amount: order.total.toFixed(2),
          },
        },
        now,
      );
      await tx.auditLog.create({
        data: {
          businessId,
          actorUserId: actor.userId,
          action: 'COMMERCE_ORDER_CASH_CONFIRMED',
          entityType: 'CommerceOrder',
          entityId: order.id,
          metadata: {
            number: order.number,
            method: order.paymentMethod,
            amount: order.total.toFixed(2),
            currency: order.currency,
          },
        },
      });
    });
    return this.detail(businessId, orderId, actor);
  }

  /** "Devolución hecha": la registra una persona; el sistema nunca la simula. */
  async markRefunded(
    businessId: string,
    orderId: string,
    actor: Actor,
    dto: RefundDoneDto,
  ) {
    if (actor.role !== 'OWNER' && actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Solo el dueño o un administrador pueden registrar devoluciones.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      const order = await tx.commerceOrder.findFirst({
        where: { id: orderId, businessId },
      });
      if (!order) throw new NotFoundException('Pedido no encontrado.');
      if (order.paymentStatus === 'REFUNDED') return;
      if (order.paymentStatus !== 'REFUND_PENDING') {
        throw new ConflictException({
          statusCode: 409,
          code: 'NO_REFUND_PENDING',
          message: 'Este pedido no tiene una devolución pendiente.',
        });
      }
      const now = new Date();
      const updated = await tx.commerceOrder.updateMany({
        where: { id: order.id, businessId, paymentStatus: 'REFUND_PENDING' },
        data: {
          paymentStatus: 'REFUNDED',
          refundedAt: now,
          refundedById: actor.userId,
          version: { increment: 1 },
          ...([
            'REFUND_REQUIRED',
            'PAID_AFTER_CLOSE',
            'DUPLICATE_PAYMENT',
          ].includes(order.needsAttention ?? '')
            ? { needsAttention: null }
            : {}),
        },
      });
      if (updated.count !== 1) return;
      await recordOrderEvent(
        tx,
        { ...order, paymentStatus: 'REFUNDED' },
        {
          type: 'refund_completed',
          actorType: 'STAFF',
          actorUserId: actor.userId,
          paymentFrom: 'REFUND_PENDING',
          paymentTo: 'REFUNDED',
          reason: dto.note?.trim() || null,
        },
        now,
      );
      await tx.auditLog.create({
        data: {
          businessId,
          actorUserId: actor.userId,
          action: 'COMMERCE_ORDER_REFUND_RECORDED',
          entityType: 'CommerceOrder',
          entityId: order.id,
          metadata: {
            number: order.number,
            amount: order.total.toFixed(2),
            currency: order.currency,
          },
        },
      });
    });
    return this.detail(businessId, orderId, actor);
  }

  // ── Solicitudes del comprador (D6) ─────────────────────────────────────

  /**
   * Registra una solicitud del comprador. En C3.3 no hay canal público (el
   * seguimiento y el botón de arrepentimiento llegan en C3.4): este método es
   * el contrato que van a usar. Nunca rechaza: "fuera de plazo" solo informa.
   */
  async openRequest(
    orderId: string,
    type: CommerceOrderRequestType,
    buyerMessage: string | null,
    now = new Date(),
  ) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.commerceOrder.findUniqueOrThrow({
        where: { id: orderId },
      });
      const right = order.withdrawal as {
        days?: number;
        dayKind?: string;
      } | null;
      // Solo informa al comercio; nunca impide enviar la solicitud.
      const outOfTerm =
        type === 'WITHDRAWAL' && right?.days
          ? now >
            withdrawalDeadline(
              order.fulfilledAt ?? order.placedAt,
              right.days,
              right.dayKind,
            )
          : false;
      const request = await tx.commerceOrderRequest.create({
        data: {
          orderId,
          businessId: order.businessId,
          type,
          buyerMessage: buyerMessage?.slice(0, 500) ?? null,
          outOfTerm,
          receiptNumber: `S-${order.number}-${randomBytes(4).toString('hex').toUpperCase()}`,
          createdAt: now,
        },
      });
      await recordOrderEvent(
        tx,
        order,
        {
          type: 'request_opened',
          actorType: 'BUYER',
          reason: type,
          metadata: {
            requestId: request.id,
            requestType: type,
            receiptNumber: request.receiptNumber,
            outOfTerm,
          },
          dedupeSuffix: request.id,
        },
        now,
      );
      return request;
    });
  }

  /** El comercio decide una solicitud: con motivo si rechaza, siempre auditado. */
  async decideRequest(
    businessId: string,
    orderId: string,
    requestId: string,
    actor: Actor,
    dto: RequestDecisionDto,
  ) {
    if (actor.role !== 'OWNER' && actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Solo el dueño o un administrador responden solicitudes.',
      );
    }
    if (
      dto.decision === 'DECLINE' &&
      (!dto.legalBasis || !dto.response?.trim())
    ) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        code: 'REASON_REQUIRED',
        message:
          'Para rechazar, elegí el motivo y escribí la respuesta para el comprador.',
      });
    }
    await this.prisma.$transaction(async (tx) => {
      const order = await tx.commerceOrder.findFirst({
        where: { id: orderId, businessId },
      });
      if (!order) throw new NotFoundException('Pedido no encontrado.');
      const request = await tx.commerceOrderRequest.findFirst({
        where: { id: requestId, orderId, businessId },
      });
      if (!request) throw new NotFoundException('Solicitud no encontrada.');
      const now = new Date();
      const decided = await tx.commerceOrderRequest.updateMany({
        where: { id: request.id, status: 'OPEN' },
        data: {
          status: dto.decision === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED',
          storeResponse: dto.response?.trim() || null,
          legalBasis: dto.decision === 'DECLINE' ? dto.legalBasis : null,
          decidedById: actor.userId,
          decidedAt: now,
        },
      });
      if (decided.count !== 1) return; // ya decidida (doble clic u otra persona)

      if (dto.decision === 'ACCEPT') {
        if (
          request.type === 'CANCELLATION' &&
          ACTION_RULES.CANCEL.from.includes(order.status)
        ) {
          if (order.version !== dto.version) throw changed(order);
          await this.applyStaffTransition(tx, order, 'CANCEL', actor, {
            reason: 'BUYER_REQUEST',
            note: null,
            restock: dto.restock === true,
          });
        } else if (order.paymentStatus === 'PAID') {
          // Devolución o arrepentimiento sobre un pedido cobrado: hay que devolver.
          const refund = await tx.commerceOrder.updateMany({
            where: { id: order.id, paymentStatus: 'PAID' },
            data: {
              paymentStatus: 'REFUND_PENDING',
              needsAttention: 'REFUND_REQUIRED',
              version: { increment: 1 },
            },
          });
          if (refund.count === 1) {
            await recordOrderEvent(
              tx,
              { ...order, paymentStatus: 'REFUND_PENDING' },
              {
                type: 'refund_required',
                actorType: 'STAFF',
                actorUserId: actor.userId,
                paymentFrom: 'PAID',
                paymentTo: 'REFUND_PENDING',
                reason: request.type,
                metadata: {
                  requestId: request.id,
                  amount: order.total.toFixed(2),
                },
              },
              now,
            );
          }
        }
      }
      await recordOrderEvent(
        tx,
        order,
        {
          type: 'request_decided',
          actorType: 'STAFF',
          actorUserId: actor.userId,
          reason: dto.decision,
          metadata: {
            requestId: request.id,
            requestType: request.type,
            receiptNumber: request.receiptNumber,
            legalBasis: dto.legalBasis ?? null,
          },
          dedupeSuffix: request.id,
        },
        now,
      );
      await tx.auditLog.create({
        data: {
          businessId,
          actorUserId: actor.userId,
          action: 'COMMERCE_ORDER_REQUEST_DECIDED',
          entityType: 'CommerceOrderRequest',
          entityId: request.id,
          metadata: {
            orderId: order.id,
            number: order.number,
            type: request.type,
            decision: dto.decision,
            legalBasis: dto.legalBasis ?? null,
          },
        },
      });
    });
    return this.detail(businessId, orderId, actor);
  }

  // ── Configuración de pedidos ───────────────────────────────────────────

  async settings(businessId: string, now = new Date()) {
    return this.settingsView(await this.storeOf(businessId), now);
  }

  async updateSettings(
    businessId: string,
    actor: Actor,
    dto: UpdateOrderSettingsDto,
  ) {
    const store = await this.storeOf(businessId);
    const timeout =
      dto.acceptanceTimeoutMinutes ?? store.acceptanceTimeoutMinutes;
    const alert = dto.attentionAlertMinutes ?? store.attentionAlertMinutes;
    if (alert >= timeout) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        code: 'ALERT_AFTER_TIMEOUT',
        message: 'La alerta tiene que llegar antes del vencimiento.',
      });
    }
    // Cambiar los plazos nunca altera pedidos ya hechos: cada uno guardó su vencimiento.
    const updated = await this.prisma.commerceStore.update({
      where: { id: store.id },
      data: {
        acceptanceTimeoutMinutes: timeout,
        attentionAlertMinutes: alert,
        ...(dto.operatorsCanConfirmCash !== undefined
          ? { operatorsCanConfirmCash: dto.operatorsCanConfirmCash }
          : {}),
      },
      select: {
        id: true,
        acceptanceTimeoutMinutes: true,
        attentionAlertMinutes: true,
        operatorsCanConfirmCash: true,
        ordersPausedAt: true,
        ordersPausedUntil: true,
        ordersPausedReason: true,
        maxConcurrentOrders: true,
      },
    });
    await this.prisma.auditLog.create({
      data: {
        businessId,
        actorUserId: actor.userId,
        action: 'COMMERCE_ORDER_SETTINGS_UPDATED',
        entityType: 'CommerceStore',
        entityId: store.id,
        metadata: {
          before: {
            acceptanceTimeoutMinutes: store.acceptanceTimeoutMinutes,
            attentionAlertMinutes: store.attentionAlertMinutes,
            operatorsCanConfirmCash: store.operatorsCanConfirmCash,
          },
          after: {
            acceptanceTimeoutMinutes: updated.acceptanceTimeoutMinutes,
            attentionAlertMinutes: updated.attentionAlertMinutes,
            operatorsCanConfirmCash: updated.operatorsCanConfirmCash,
          },
        },
      },
    });
    return this.settingsView(updated, new Date());
  }

  private settingsView(
    store: {
      acceptanceTimeoutMinutes: number;
      attentionAlertMinutes: number;
      operatorsCanConfirmCash: boolean;
      ordersPausedAt: Date | null;
      ordersPausedUntil: Date | null;
      ordersPausedReason: string | null;
      maxConcurrentOrders: number | null;
    },
    now: Date,
  ) {
    const paused =
      store.ordersPausedAt !== null &&
      (store.ordersPausedUntil === null || store.ordersPausedUntil > now);
    return {
      acceptanceTimeoutMinutes: store.acceptanceTimeoutMinutes,
      attentionAlertMinutes: store.attentionAlertMinutes,
      operatorsCanConfirmCash: store.operatorsCanConfirmCash,
      maxConcurrentOrders: store.maxConcurrentOrders,
      pause: {
        paused,
        until: paused ? (store.ordersPausedUntil?.toISOString() ?? null) : null,
        reason: paused ? store.ordersPausedReason : null,
      },
    };
  }
}

function changed(order: CommerceOrder, message?: string) {
  return new ConflictException({
    statusCode: 409,
    code: 'ORDER_CHANGED',
    message:
      message ??
      `Este pedido cambió mientras lo mirabas: ahora está ${STATUS_LABELS[order.status].toLowerCase()}.`,
    details: { status: order.status, version: order.version },
  });
}

function maskPhone(e164: string) {
  return `•••• ${e164.slice(-3)}`;
}

function maskEmail(email: string) {
  const [user, domain] = email.split('@');
  return `${user.slice(0, 1)}•••@${domain}`;
}

/** Día local (YYYY-MM-DD) de la tienda en un momento dado. */
async function storeLocalDay(
  tx: Prisma.TransactionClient,
  storeId: string,
  at: Date,
) {
  const store = await tx.commerceStore.findUnique({
    where: { id: storeId },
    select: { timezone: true, business: { select: { timezone: true } } },
  });
  const timeZone =
    store?.timezone ?? store?.business.timezone ?? 'America/Montevideo';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/**
 * Fin del plazo de arrepentimiento (fin del último día). Días hábiles: se
 * saltean sábados y domingos, sin feriados — siempre a favor del comprador,
 * porque el dato solo informa.
 */
export function withdrawalDeadline(
  from: Date,
  days: number,
  dayKind?: string,
): Date {
  const d = new Date(from);
  if (dayKind === 'HABILES') {
    let added = 0;
    while (added < days) {
      d.setUTCDate(d.getUTCDate() + 1);
      const wd = d.getUTCDay();
      if (wd !== 0 && wd !== 6) added++;
    }
  } else {
    d.setUTCDate(d.getUTCDate() + days);
  }
  d.setUTCHours(23, 59, 59, 999);
  return d;
}
