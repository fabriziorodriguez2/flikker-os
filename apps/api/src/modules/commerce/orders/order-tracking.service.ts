import {
  ConflictException,
  GoneException,
  Injectable,
  ServiceUnavailableException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  Prisma,
  type CommerceOrder,
  type CommerceOrderRequestType,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { normalizeBuyerPhone } from '../storefront/checkout-rules';
import type { StorefrontMode } from '../storefront/storefront-views';
import {
  StorefrontService,
  trackingReadOnly,
  type StoreWithBusiness,
} from '../storefront/storefront.service';
import { recordOrderEvent } from './order-events';
import { closePayment, isFinal, PENDING_STATUSES } from './order-state';
import { releaseReservations } from './order-stock';
import { OrdersService, withdrawalDeadline } from './orders.service';
import { trackingUrl } from '../notifications/order-notifications.sender';
import {
  isTrackingTokenShape,
  sameToken,
  trackingAvailable,
  trackingToken,
  trackingTokenHash,
} from './tracking-token';

const NOT_FOUND = 'No encontramos ese pedido. Revisá el enlace.';

type Step = {
  key: string;
  label: string;
  state: 'done' | 'current' | 'todo';
  at: string | null;
};

const PICKUP_STEPS = [
  { key: 'PLACED', label: 'Recibido' },
  { key: 'ACCEPTED', label: 'Aceptado' },
  { key: 'PREPARING', label: 'En preparación' },
  { key: 'READY_FOR_PICKUP', label: 'Listo para retirar' },
  { key: 'PICKED_UP', label: 'Retirado' },
] as const;
const DELIVERY_STEPS = [
  { key: 'PLACED', label: 'Recibido' },
  { key: 'ACCEPTED', label: 'Aceptado' },
  { key: 'PREPARING', label: 'En preparación' },
  { key: 'READY', label: 'Listo' },
  { key: 'OUT_FOR_DELIVERY', label: 'En camino' },
  { key: 'DELIVERED', label: 'Entregado' },
] as const;

/** Textos para el comprador: claros, sin estados internos. */
const STATUS_TEXT: Record<
  CommerceOrder['status'],
  { title: string; detail: string }
> = {
  PENDING_PAYMENT: {
    title: 'Esperando el pago',
    detail: 'Cuando se apruebe el pago, el comercio recibe tu pedido.',
  },
  PENDING_ACCEPTANCE: {
    title: 'Pedido recibido',
    detail:
      'El comercio lo está revisando. Te avisamos acá apenas lo confirme.',
  },
  ACCEPTED: {
    title: 'Pedido aceptado',
    detail: 'El comercio confirmó tu pedido.',
  },
  PREPARING: {
    title: 'Lo están preparando',
    detail: 'Tu pedido está en preparación.',
  },
  READY_FOR_PICKUP: {
    title: 'Listo para retirar',
    detail: 'Ya podés pasar a buscarlo.',
  },
  READY_FOR_DELIVERY: {
    title: 'Listo para salir',
    detail: 'Tu pedido está listo y sale en breve hacia tu dirección.',
  },
  OUT_FOR_DELIVERY: {
    title: 'En camino',
    detail: 'Tu pedido salió y va hacia tu dirección.',
  },
  PICKED_UP: { title: 'Retirado', detail: '¡Gracias por tu compra!' },
  DELIVERED: { title: 'Entregado', detail: '¡Gracias por tu compra!' },
  COMPLETED: { title: 'Pedido terminado', detail: '¡Gracias por tu compra!' },
  REJECTED: {
    title: 'No pudo ser aceptado',
    detail: 'El comercio no pudo tomar tu pedido.',
  },
  CANCELLED: { title: 'Pedido cancelado', detail: 'Este pedido se canceló.' },
  EXPIRED: {
    title: 'No fue confirmado a tiempo',
    detail: 'El comercio no llegó a confirmarlo, así que quedó sin efecto.',
  },
};

const NO_ACTIONS = {
  cancel: false,
  requestCancellation: false,
  requestReturn: false,
  reportDeliveryIssue: false,
  withdraw: false,
};

function assertOperable(store: StoreWithBusiness) {
  if (trackingReadOnly(store)) {
    throw new ConflictException({
      statusCode: 409,
      code: 'STORE_UNAVAILABLE',
      message:
        'El comercio no está operando en Flikker en este momento. Escribile por sus datos de contacto.',
    });
  }
}

const REQUESTS_AFTER_ACCEPT = [
  'ACCEPTED',
  'PREPARING',
  'READY_FOR_PICKUP',
  'READY_FOR_DELIVERY',
  'OUT_FOR_DELIVERY',
];
const FULFILLED = ['PICKED_UP', 'DELIVERED', 'COMPLETED'];

export type BuyerRequestType = CommerceOrderRequestType;

/**
 * C3.4 — Seguimiento del comprador por enlace privado (sin cuenta).
 *
 * El pedido se busca SOLO por hash del token y por tienda; un token de otra
 * tienda, inválido o vencido responde igual que uno inexistente (o 410 si el
 * enlace venció, para ofrecer recuperarlo). El número público nunca sirve
 * para acceder. La respuesta no lleva teléfono, email ni datos internos.
 */
@Injectable()
export class OrderTrackingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storefront: StorefrontService,
    private readonly orders: OrdersService,
  ) {}

  // ── Resolución ──

  /** Tienda pública: cualquier tienda con el módulo encendido (un pedido se sigue aunque se despublique). */
  async publicStore(subdomain: string) {
    return this.storefront.resolveForTracking(subdomain);
  }

  previewStore(businessId: string) {
    return this.storefront.resolvePreview(businessId);
  }

  async find(
    store: StoreWithBusiness,
    token: string,
    mode: StorefrontMode,
    now = new Date(),
  ) {
    if (!trackingAvailable()) throw trackingUnavailable();
    if (!isTrackingTokenShape(token)) throw new NotFoundException(NOT_FOUND);
    const order = await this.prisma.commerceOrder.findFirst({
      where: {
        trackingTokenHash: trackingTokenHash(token),
        storeId: store.id,
        // Los pedidos de prueba solo se ven desde la vista previa del dueño.
        test: mode === 'preview',
      },
    });
    if (
      !order ||
      !sameToken(trackingToken(order.id, order.trackingTokenVersion), token)
    ) {
      throw new NotFoundException(NOT_FOUND);
    }
    if (order.trackingTokenExpiresAt && order.trackingTokenExpiresAt < now) {
      throw new GoneException({
        statusCode: 410,
        code: 'TRACKING_EXPIRED',
        message:
          'Este enlace venció. Pedí uno nuevo con el número de pedido y tu contacto.',
      });
    }
    return order;
  }

  // ── Vista ──

  async view(
    store: StoreWithBusiness,
    token: string,
    mode: StorefrontMode,
    now = new Date(),
  ) {
    const found = await this.find(store, token, mode, now);
    const order = await this.prisma.commerceOrder.findUniqueOrThrow({
      where: { id: found.id },
      include: {
        items: { orderBy: { position: 'asc' } },
        requests: { orderBy: { createdAt: 'asc' } },
      },
    });
    const snapshot = order.storeSnapshot as {
      name?: string;
      phone?: string | null;
      email?: string | null;
      address?: string | null;
      city?: string | null;
      pickupInstructions?: string | null;
    };
    const address = order.deliveryAddress as {
      text?: string;
      apartment?: string | null;
      neighborhood?: { name: string } | null;
      zone?: {
        etaMinMinutes: number | null;
        etaMaxMinutes: number | null;
      } | null;
    } | null;
    const withdrawal = order.withdrawal as {
      days?: number;
      dayKind?: string;
      summary?: string;
      regime?: string;
      buttonRequired?: boolean;
    };
    const deadline = withdrawal?.days
      ? withdrawalDeadline(
          order.fulfilledAt ?? order.placedAt,
          withdrawal.days,
          withdrawal.dayKind,
        )
      : null;
    const openTypes = new Set(
      order.requests.filter((r) => r.status === 'OPEN').map((r) => r.type),
    );
    const readOnly = trackingReadOnly(store);
    const actions = readOnly ? NO_ACTIONS : this.actions(order, openTypes);
    return {
      version: order.version,
      updatedAt: order.updatedAt.toISOString(),
      serverTime: now.toISOString(),
      test: order.test,
      number: order.number,
      placedAt: order.placedAt.toISOString(),
      status: STATUS_TEXT[order.status],
      state:
        isFinal(order.status) && !FULFILLED.includes(order.status)
          ? 'CLOSED'
          : FULFILLED.includes(order.status)
            ? 'DONE'
            : 'IN_PROGRESS',
      fulfillment: order.fulfillment,
      steps: this.steps(order),
      estimatedReadyAt: !isFinal(order.status)
        ? (order.estimatedReadyAt?.toISOString() ?? null)
        : null,
      eta:
        order.fulfillment === 'DELIVERY' && address?.zone
          ? { min: address.zone.etaMinMinutes, max: address.zone.etaMaxMinutes }
          : null,
      store: {
        name: snapshot?.name ?? store.publicName ?? store.business.name,
        phone: snapshot?.phone ?? null,
        email: snapshot?.email ?? null,
        address:
          [snapshot?.address, snapshot?.city].filter(Boolean).join(', ') ||
          null,
        pickupInstructions:
          order.fulfillment === 'PICKUP'
            ? (snapshot?.pickupInstructions ?? null)
            : null,
      },
      delivery:
        order.fulfillment === 'DELIVERY' && address
          ? {
              address: [address.text, address.apartment]
                .filter(Boolean)
                .join(' · '),
              neighborhood: address.neighborhood?.name ?? null,
            }
          : null,
      items: order.items.map((i) => ({
        name: i.productName,
        variant: i.variantName,
        options: (i.options as { name: string }[]).map((o) => o.name),
        quantity: i.quantity,
        total: i.lineTotal.toFixed(2),
      })),
      totals: {
        subtotal: order.subtotal.toFixed(2),
        deliveryFee: order.deliveryFee.toFixed(2),
        total: order.total.toFixed(2),
        currency: order.currency,
      },
      payment: this.paymentText(order),
      requests: order.requests.map((r) => ({
        type: r.type,
        status: r.status,
        receiptNumber: r.receiptNumber,
        createdAt: r.createdAt.toISOString(),
        storeResponse: r.storeResponse,
      })),
      actions,
      // Negocio suspendido: se ve el pedido y el contacto, sin acciones.
      readOnly,
      withdrawal: {
        summary: withdrawal?.summary ?? null,
        deadline: deadline?.toISOString() ?? null,
        outOfTerm: deadline ? now > deadline : false,
        buttonRequired: Boolean(withdrawal?.buttonRequired),
      },
    };
  }

  private steps(order: CommerceOrder): Step[] {
    const defs: readonly { key: string; label: string }[] =
      order.fulfillment === 'PICKUP' ? PICKUP_STEPS : DELIVERY_STEPS;
    const at: Record<string, Date | null> = {
      PLACED: order.placedAt,
      ACCEPTED: order.acceptedAt,
      PREPARING: order.preparingAt,
      READY_FOR_PICKUP: order.readyAt,
      // Delivery (C3.5): "Listo para salir" es un paso propio. Pedidos
      // anteriores, o si el comercio lo salteó, se marca con la salida.
      READY: order.readyAt ?? order.outForDeliveryAt,
      OUT_FOR_DELIVERY: order.outForDeliveryAt,
      PICKED_UP: order.fulfilledAt,
      DELIVERED: order.fulfilledAt,
    };
    let lastDone = -1;
    defs.forEach((d, i) => {
      if (at[d.key]) lastDone = i;
    });
    const closed = isFinal(order.status) && !FULFILLED.includes(order.status);
    return defs.map((d, i) => ({
      key: d.key,
      label: d.label,
      // Un paso salteado (p. ej. "En preparación") se marca hecho si el siguiente lo está.
      state:
        i <= lastDone
          ? ('done' as const)
          : i === lastDone + 1 && !closed
            ? ('current' as const)
            : ('todo' as Step['state']),
      at: at[d.key]?.toISOString() ?? null,
    }));
  }

  private paymentText(order: CommerceOrder) {
    const amount = order.total.toFixed(2);
    const cash = order.paymentMethod !== 'MERCADO_PAGO';
    const how =
      order.paymentMethod === 'CASH_ON_PICKUP'
        ? 'en efectivo al retirar'
        : order.paymentMethod === 'CASH_ON_DELIVERY'
          ? 'en efectivo al recibir'
          : 'con Mercado Pago';
    switch (order.paymentStatus) {
      case 'PAID':
        return {
          status: 'PAID',
          title: 'Pagado',
          detail: `Pagaste ${how}.`,
          amount,
        };
      case 'REFUND_PENDING':
        // Nunca se presenta como devuelto si todavía no lo está.
        return {
          status: 'REFUND_PENDING',
          title: 'Devolución pendiente',
          detail:
            'El comercio tiene que devolverte el dinero. Todavía no está hecha: te avisamos acá cuando la registre.',
          amount,
        };
      case 'REFUNDED':
        return {
          status: 'REFUNDED',
          title: 'Dinero devuelto',
          detail: 'El comercio registró la devolución.',
          amount,
        };
      case 'VOIDED':
        return {
          status: 'VOIDED',
          title: 'Sin cobro',
          detail: 'No se te cobró nada.',
          amount,
        };
      case 'PROCESSING':
        return {
          status: 'PROCESSING',
          title: 'Pago en proceso',
          detail: 'Estamos esperando la confirmación del pago.',
          amount,
        };
      case 'FAILED':
        return {
          status: 'FAILED',
          title: 'El pago no se completó',
          detail: 'No se te cobró nada.',
          amount,
        };
      default:
        return {
          status: 'PENDING',
          title: cash ? `Pagás ${how}` : 'Pago pendiente',
          detail: cash
            ? 'Todavía no se cobró nada.'
            : 'Todavía no se registró el pago.',
          amount,
        };
    }
  }

  private actions(order: CommerceOrder, open: Set<string>) {
    const pending = PENDING_STATUSES.includes(order.status);
    return {
      // Antes de la aceptación cancela directo (salvo pago en proceso: hay que esperar).
      cancel: pending && order.paymentStatus !== 'PROCESSING',
      requestCancellation:
        REQUESTS_AFTER_ACCEPT.includes(order.status) &&
        !open.has('CANCELLATION'),
      requestReturn: FULFILLED.includes(order.status) && !open.has('RETURN'),
      reportDeliveryIssue:
        order.fulfillment === 'DELIVERY' &&
        ['OUT_FOR_DELIVERY', 'DELIVERED', 'COMPLETED'].includes(order.status) &&
        !open.has('DELIVERY_ISSUE'),
      // El arrepentimiento nunca se bloquea por plazo ni por excepciones: solo se informa.
      withdraw:
        [...REQUESTS_AFTER_ACCEPT, ...FULFILLED].includes(order.status) &&
        !open.has('WITHDRAWAL'),
    };
  }

  // ── Acciones del comprador ──

  /** Cancelar antes de que el comercio acepte. Idempotente: si ya está cancelado, devuelve la vista. */
  async cancel(
    store: StoreWithBusiness,
    token: string,
    mode: StorefrontMode,
    now = new Date(),
  ) {
    const order = await this.find(store, token, mode, now);
    assertOperable(store);
    if (order.status === 'CANCELLED' && order.closedBy === 'BUYER')
      return this.view(store, token, mode, now);
    if (!PENDING_STATUSES.includes(order.status)) {
      throw new ConflictException({
        statusCode: 409,
        code: 'CANNOT_CANCEL',
        message:
          'El comercio ya aceptó tu pedido: podés pedir la cancelación y te responden.',
      });
    }
    if (order.paymentStatus === 'PROCESSING') {
      throw new ConflictException({
        statusCode: 409,
        code: 'PAYMENT_IN_PROGRESS',
        message:
          'Tu pago se está procesando. Esperá unos minutos y probá de nuevo.',
      });
    }
    await this.prisma.$transaction(async (tx) => {
      const pay = closePayment(order.paymentStatus);
      const updated = await tx.commerceOrder.updateMany({
        where: { id: order.id, status: order.status, version: order.version },
        data: {
          status: 'CANCELLED',
          cancelledAt: now,
          expiresAt: null,
          closedBy: 'BUYER',
          closeReason: 'BUYER_REQUEST',
          paymentStatus: pay.payment,
          ...(pay.refundRequired ? { needsAttention: 'REFUND_REQUIRED' } : {}),
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        // Doble envío: si otra solicitud del comprador ya lo canceló, es lo mismo.
        const current = await tx.commerceOrder.findUniqueOrThrow({
          where: { id: order.id },
        });
        if (current.status === 'CANCELLED' && current.closedBy === 'BUYER')
          return;
        throw new ConflictException({
          statusCode: 409,
          code: 'ORDER_CHANGED',
          message: 'Tu pedido cambió mientras lo mirabas. Actualizá la página.',
        });
      }
      const after = {
        ...order,
        status: 'CANCELLED' as const,
        paymentStatus: pay.payment,
      };
      const stock = await releaseReservations(
        tx,
        order.id,
        'CANCELLED',
        ['ACTIVE'],
        now,
      );
      await recordOrderEvent(
        tx,
        after,
        {
          type: 'order_cancelled',
          actorType: 'BUYER',
          fromStatus: order.status,
          toStatus: 'CANCELLED',
          paymentFrom:
            pay.payment !== order.paymentStatus ? order.paymentStatus : null,
          paymentTo: pay.payment !== order.paymentStatus ? pay.payment : null,
          reason: 'BUYER_REQUEST',
          metadata: { releasedUnits: stock.units },
        },
        now,
      );
      if (pay.refundRequired) {
        await recordOrderEvent(
          tx,
          after,
          {
            type: 'refund_required',
            actorType: 'SYSTEM',
            paymentFrom: 'PAID',
            paymentTo: 'REFUND_PENDING',
            reason: 'BUYER_CANCELLED',
          },
          now,
        );
      }
    });
    return this.view(store, token, mode, now);
  }

  /** Solicitud con comprobante. Repetir la misma devuelve la que ya está abierta. */
  async request(
    store: StoreWithBusiness,
    token: string,
    mode: StorefrontMode,
    type: BuyerRequestType,
    message: string | null,
    now = new Date(),
  ) {
    const order = await this.find(store, token, mode, now);
    assertOperable(store);
    const open = await this.prisma.commerceOrderRequest.findMany({
      where: { orderId: order.id, status: 'OPEN' },
      select: { type: true },
    });
    const allowed = this.actions(order, new Set(open.map((r) => r.type)));
    const existing = await this.prisma.commerceOrderRequest.findFirst({
      where: { orderId: order.id, type, status: 'OPEN' },
    });
    if (existing)
      return {
        receipt: receiptView(existing),
        view: await this.view(store, token, mode, now),
      };
    const ok =
      (type === 'CANCELLATION' && allowed.requestCancellation) ||
      (type === 'RETURN' && allowed.requestReturn) ||
      (type === 'DELIVERY_ISSUE' && allowed.reportDeliveryIssue) ||
      (type === 'WITHDRAWAL' && allowed.withdraw);
    if (!ok) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        code: 'REQUEST_NOT_AVAILABLE',
        message: 'En este momento del pedido no corresponde esa solicitud.',
      });
    }
    let created: Awaited<ReturnType<OrdersService['openRequest']>>;
    try {
      created = await this.orders.openRequest(
        order.id,
        type,
        message?.trim() || null,
        now,
      );
    } catch (error) {
      // Dos envíos simultáneos: el índice único deja una sola abierta.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        created = await this.prisma.commerceOrderRequest.findFirstOrThrow({
          where: { orderId: order.id, type, status: 'OPEN' },
        });
      } else throw error;
    }
    return {
      receipt: receiptView(created),
      view: await this.view(store, token, mode, now),
    };
  }

  /**
   * Recuperar el enlace: número de pedido + el celular o email con que se
   * compró. La respuesta es SIEMPRE la misma (no confirma si existe). Si
   * coincide y hay email registrado, se le envía el enlace a ESE email (nunca
   * a uno que escriba quien pide).
   */
  async recover(
    store: StoreWithBusiness,
    number: number,
    contact: string,
    mode: StorefrontMode,
    now = new Date(),
  ) {
    const order = await this.matchByContact(store, number, contact, mode);
    if (order?.buyerEmail) {
      await this.prisma.$executeRaw`
        INSERT INTO commerce_notifications (id, business_id, order_id, channel, template, dedupe_key, status, attempts, next_attempt_at, created_at, updated_at)
        VALUES (gen_random_uuid(), ${order.businessId}, ${order.id}, 'EMAIL', 'TRACKING_LINK',
                ${`recover:${order.id}:${order.trackingTokenVersion}:${now.toISOString().slice(0, 13)}`},
                'PENDING', 0, ${now}, ${now}, ${now})
        ON CONFLICT (dedupe_key) DO NOTHING`;
    }
    return {
      message:
        'Si los datos coinciden con un pedido, te enviamos el enlace al email que usaste al comprar. Si compraste sin email, pedíselo al comercio.',
    };
  }

  /**
   * Botón de arrepentimiento: número + contacto. Solo crea la solicitud si
   * los datos coinciden con un pedido real de esta tienda; nunca sobre
   * operaciones inexistentes. Fuera de plazo igual se recibe (solo informa).
   */
  async withdrawalByForm(
    store: StoreWithBusiness,
    number: number,
    contact: string,
    message: string | null,
    mode: StorefrontMode,
    now = new Date(),
  ) {
    const order = await this.matchByContact(store, number, contact, mode);
    if (
      !order ||
      ![
        'ACCEPTED',
        'PREPARING',
        'READY_FOR_PICKUP',
        'READY_FOR_DELIVERY',
        'OUT_FOR_DELIVERY',
        ...FULFILLED,
      ].includes(order.status)
    ) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'NO_MATCH',
        message:
          'No encontramos un pedido confirmado con esos datos. Revisá el número y el contacto con que compraste.',
      });
    }
    const existing = await this.prisma.commerceOrderRequest.findFirst({
      where: { orderId: order.id, type: 'WITHDRAWAL', status: 'OPEN' },
    });
    if (existing) return { receipt: receiptView(existing) };
    try {
      return {
        receipt: receiptView(
          await this.orders.openRequest(
            order.id,
            'WITHDRAWAL',
            message?.trim() || null,
            now,
          ),
        ),
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return {
          receipt: receiptView(
            await this.prisma.commerceOrderRequest.findFirstOrThrow({
              where: { orderId: order.id, type: 'WITHDRAWAL', status: 'OPEN' },
            }),
          ),
        };
      }
      throw error;
    }
  }

  private async matchByContact(
    store: StoreWithBusiness,
    number: number,
    contact: string,
    mode: StorefrontMode,
  ) {
    const value = contact.trim();
    const phone = /@/.test(value) ? null : normalizeBuyerPhone(value);
    const email = /@/.test(value) ? value.toLowerCase() : null;
    if (!phone && !email) return null;
    return this.prisma.commerceOrder.findFirst({
      where: {
        storeId: store.id,
        // Vista previa: pedidos de prueba; tienda pública: solo reales.
        test: mode === 'preview',
        number,
        piiAnonymizedAt: null,
        ...(phone ? { buyerPhoneE164: phone } : { buyerEmail: email }),
      },
    });
  }

  /** Panel: enlace nuevo (el anterior deja de valer). Devuelve el token una sola vez. */
  async rotate(
    businessId: string,
    orderId: string,
    actorUserId: string,
    now = new Date(),
  ) {
    const order = await this.prisma.commerceOrder.findFirst({
      where: { id: orderId, businessId },
      include: { store: { select: { subdomain: true } } },
    });
    if (!order) throw new NotFoundException('Pedido no encontrado.');
    if (!trackingAvailable()) throw trackingUnavailable();
    const version = order.trackingTokenVersion + 1;
    const token = trackingToken(order.id, version);
    await this.prisma.$transaction([
      this.prisma.commerceOrder.update({
        where: { id: order.id },
        data: {
          trackingTokenVersion: version,
          trackingTokenHash: trackingTokenHash(token),
          trackingTokenExpiresAt: new Date(now.getTime() + 120 * 86_400_000),
        },
      }),
      this.prisma.auditLog.create({
        data: {
          businessId,
          actorUserId,
          action: 'COMMERCE_ORDER_TRACKING_LINK_ROTATED',
          entityType: 'CommerceOrder',
          entityId: order.id,
          metadata: { number: order.number, version },
        },
      }),
    ]);
    return {
      token,
      test: order.test,
      // Prueba: la vista previa del dueño; real: la tienda del comercio.
      url:
        order.test || !order.store.subdomain
          ? `/vista-previa-tienda/pedido/${token}`
          : trackingUrl(order.store.subdomain, token),
      expiresAt: new Date(now.getTime() + 120 * 86_400_000).toISOString(),
    };
  }
}

function trackingUnavailable() {
  return new ServiceUnavailableException({
    statusCode: 503,
    code: 'TRACKING_UNAVAILABLE',
    message: 'El seguimiento de pedidos no está disponible en este momento.',
  });
}

function receiptView(r: {
  type: string;
  receiptNumber: string;
  status: string;
  createdAt: Date;
  outOfTerm: boolean;
}) {
  return {
    type: r.type,
    receiptNumber: r.receiptNumber,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    outOfTerm: r.outOfTerm,
  };
}
