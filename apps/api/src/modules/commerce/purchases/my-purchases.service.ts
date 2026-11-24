import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { FlikkerAccountSessionsRepository } from '../../flikker-account/flikker-account-sessions.repository';
import { ORDER_STATUS_TEXT, orderPaymentText } from '../orders/order-text';
import { isFinal } from '../orders/order-state';
import {
  trackingAvailable,
  trackingToken,
  trackingTokenHash,
} from '../orders/tracking-token';
import { trackingReadOnly } from '../storefront/storefront.service';
import { publishedStoreUrl, storeOrigin } from '../store-origin';
import { subdomainProblem } from '../subdomain';
import { loadPurchaseStamps } from './purchase-stamps';

export const PURCHASES_PAGE = 20;
const CURSOR = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)\|([0-9a-f-]{36})$/;

/** Por qué no se puede abrir el seguimiento (el historial sigue disponible). */
export type TrackingUnavailable =
  | 'NOT_CONFIGURED'
  | 'NO_LINK'
  | 'REVOKED'
  | 'EXPIRED'
  | 'STORE_UNAVAILABLE';

const STORE = {
  select: {
    publicName: true,
    logoUrl: true,
    subdomain: true,
    status: true,
    business: {
      select: { name: true, logoUrl: true, status: true, isActive: true },
    },
  },
} satisfies Prisma.CommerceOrderSelect['store'];

const LIST = {
  id: true,
  businessId: true,
  number: true,
  placedAt: true,
  status: true,
  paymentStatus: true,
  paymentMethod: true,
  fulfillment: true,
  total: true,
  currency: true,
  refundedAmount: true,
  store: STORE,
} satisfies Prisma.CommerceOrderSelect;

const DETAIL = {
  ...LIST,
  subtotal: true,
  discountTotal: true,
  deliveryFee: true,
  refundedAt: true,
  completedAt: true,
  storeSnapshot: true,
  trackingTokenHash: true,
  trackingTokenVersion: true,
  trackingTokenExpiresAt: true,
  claim: { select: { receipt: true, createdAt: true } },
  items: {
    orderBy: { position: 'asc' },
    select: {
      productName: true,
      variantName: true,
      options: true,
      unitPrice: true,
      quantity: true,
      lineTotal: true,
    },
  },
} satisfies Prisma.CommerceOrderSelect;

type ListRow = Prisma.CommerceOrderGetPayload<{ select: typeof LIST }>;
type DetailRow = Prisma.CommerceOrderGetPayload<{ select: typeof DETAIL }>;

/**
 * C5.5 — Mi Flikker → Mis compras: TODAS las compras vinculadas a la cuenta,
 * de todos los comercios, de más nueva a más vieja.
 *
 * Única regla de acceso: `flikker_account_id` = cuenta de la sesión central
 * validada acá, y pedido real. El teléfono de contacto, el `Customer`, el
 * filtro por comercio o el cursor nunca amplían lo que se ve: se suman con
 * AND. Un id ajeno responde igual que uno inexistente.
 *
 * Los importes y productos salen del snapshot del pedido. Un comercio que ya
 * no vende (despublicado, suspendido, archivado) sigue en el historial, sin
 * enlace a la tienda. Uno eliminado borra sus pedidos (regla de C3).
 */
@Injectable()
export class MyPurchasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: FlikkerAccountSessionsRepository,
  ) {}

  private async scope(session: string | undefined) {
    const live = await this.sessions.resolveLive(session ?? '');
    if (!live) throw new UnauthorizedException('No session');
    return { flikkerAccountId: live.flikkerAccountId, test: false };
  }

  async list(
    session: string | undefined,
    query: { cursor?: string; businessId?: string } = {},
  ) {
    const scope = await this.scope(session);
    const after = parseCursor(query.cursor);
    const rows = await this.prisma.commerceOrder.findMany({
      where: {
        ...scope,
        ...(query.businessId ? { businessId: query.businessId } : {}),
        ...(after
          ? {
              OR: [
                { placedAt: { lt: after.at } },
                { placedAt: after.at, id: { lt: after.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
      take: PURCHASES_PAGE + 1,
      select: LIST,
    });
    const page = rows.slice(0, PURCHASES_PAGE);
    const last = page.at(-1);
    const stamps = await loadPurchaseStamps(this.prisma, page);
    return {
      // Una vez por comercio (pueden ser imágenes incrustadas): no por compra.
      logos: Object.fromEntries(
        page.flatMap((o) => {
          const logo = logoOf(o);
          return logo ? [[o.businessId, logo]] : [];
        }),
      ) as Record<string, string>,
      items: page.map((o) => ({
        ...this.summary(o),
        stamp: stamps.get(o.id)!,
      })),
      nextCursor:
        rows.length > PURCHASES_PAGE && last
          ? Buffer.from(`${last.placedAt.toISOString()}|${last.id}`).toString(
              'base64url',
            )
          : null,
    };
  }

  /** Comercios donde esta cuenta tiene compras (para el filtro). */
  async merchants(session: string | undefined) {
    const scope = await this.scope(session);
    const groups = await this.prisma.commerceOrder.groupBy({
      by: ['businessId'],
      where: scope,
      _count: { _all: true },
      orderBy: { _count: { businessId: 'desc' } },
      take: 100,
    });
    const stores = await this.prisma.commerceStore.findMany({
      where: { businessId: { in: groups.map((g) => g.businessId) } },
      select: {
        businessId: true,
        publicName: true,
        business: { select: { name: true } },
      },
    });
    const names = new Map(
      stores.map((s) => [s.businessId, s.publicName ?? s.business.name]),
    );
    return groups
      .filter((g) => names.has(g.businessId))
      .map((g) => ({
        businessId: g.businessId,
        name: names.get(g.businessId)!,
        purchases: g._count._all,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }

  async detail(session: string | undefined, ref: string, now = new Date()) {
    const order = await this.owned(session, ref);
    const stamp = (await loadPurchaseStamps(this.prisma, [order])).get(
      order.id,
    )!;
    const tracking = trackingState(order, now);
    const snapshot = order.storeSnapshot as {
      address?: string | null;
      city?: string | null;
    } | null;
    return {
      ...this.summary(order),
      logoUrl: logoOf(order),
      stamp,
      statusDetail: ORDER_STATUS_TEXT[order.status].detail,
      completedAt: order.completedAt?.toISOString() ?? null,
      items: order.items.map((i) => ({
        name: i.productName,
        variant: i.variantName,
        options: (i.options as { name: string; priceDelta?: string }[]).map(
          (o) => o.name,
        ),
        unitPrice: i.unitPrice.toFixed(2),
        quantity: i.quantity,
        total: i.lineTotal.toFixed(2),
      })),
      totals: {
        subtotal: order.subtotal.toFixed(2),
        discount: order.discountTotal.toFixed(2),
        deliveryFee: order.deliveryFee.toFixed(2),
        total: order.total.toFixed(2),
      },
      pickupAddress:
        order.fulfillment === 'PICKUP'
          ? [snapshot?.address, snapshot?.city].filter(Boolean).join(', ') ||
            null
          : null,
      refund: refundState(order),
      claim: order.claim
        ? {
            receipt: order.claim.receipt,
            linkedAt: order.claim.createdAt.toISOString(),
          }
        : null,
      tracking: tracking.ok
        ? { available: true as const, readOnly: tracking.readOnly }
        : { available: false as const, reason: tracking.reason },
    };
  }

  /**
   * Enlace de seguimiento, derivado recién al pedirlo. Lo consume SOLO el
   * servidor del host central, que redirige: el token no pasa por el
   * JavaScript ni se guarda en ningún lado.
   */
  async trackingLink(
    session: string | undefined,
    ref: string,
    now = new Date(),
  ) {
    const order = await this.owned(session, ref);
    const state = trackingState(order, now);
    if (!state.ok) return { available: false as const, reason: state.reason };
    return {
      available: true as const,
      subdomain: order.store.subdomain!,
      url: `${storeOrigin(order.store.subdomain!)}/pedido/${state.token}`,
    };
  }

  private async owned(session: string | undefined, ref: string) {
    const scope = await this.scope(session);
    const order = await this.prisma.commerceOrder.findFirst({
      where: { ...scope, id: ref },
      select: DETAIL,
    });
    if (!order) throw new NotFoundException('No encontramos esa compra.');
    return order;
  }

  private summary(o: ListRow) {
    const text = ORDER_STATUS_TEXT[o.status];
    return {
      ref: o.id,
      number: o.number,
      placedAt: o.placedAt.toISOString(),
      merchant: {
        businessId: o.businessId,
        name: o.store.publicName ?? o.store.business.name,
        storeUrl: publishedStoreUrl(o.store),
      },
      status: {
        title: text.title,
        phase: !isFinal(o.status)
          ? ('IN_PROGRESS' as const)
          : ['CANCELLED', 'REJECTED', 'EXPIRED'].includes(o.status)
            ? ('CLOSED' as const)
            : ('DONE' as const),
      },
      payment: orderPaymentText(o),
      fulfillment: o.fulfillment,
      total: o.total.toFixed(2),
      currency: o.currency,
    };
  }
}

function logoOf(o: ListRow): string | null {
  return o.store.logoUrl ?? o.store.business.logoUrl;
}

function refundState(o: DetailRow) {
  if (o.paymentStatus === 'REFUND_PENDING') {
    return { status: 'PENDING' as const, amount: o.total.toFixed(2), at: null };
  }
  if (o.paymentStatus === 'REFUNDED') {
    return {
      status: 'DONE' as const,
      amount: o.total.toFixed(2),
      at: o.refundedAt?.toISOString() ?? null,
    };
  }
  if (o.refundedAmount.gt(0)) {
    return {
      status: 'PARTIAL' as const,
      amount: o.refundedAmount.toFixed(2),
      at: null,
    };
  }
  return null;
}

/** Mismas condiciones que exige el seguimiento, verificadas antes de ofrecerlo. */
function trackingState(
  o: DetailRow,
  now: Date,
):
  | { ok: true; token: string; readOnly: boolean }
  | { ok: false; reason: TrackingUnavailable } {
  if (!trackingAvailable()) return { ok: false, reason: 'NOT_CONFIGURED' };
  if (!o.store.subdomain || subdomainProblem(o.store.subdomain)) {
    return { ok: false, reason: 'STORE_UNAVAILABLE' };
  }
  if (!o.trackingTokenHash) return { ok: false, reason: 'NO_LINK' };
  const token = trackingToken(o.id, o.trackingTokenVersion);
  // El hash guardado ya no es el de este enlace: se revocó o rotó el secreto.
  if (trackingTokenHash(token) !== o.trackingTokenHash) {
    return { ok: false, reason: 'REVOKED' };
  }
  if (o.trackingTokenExpiresAt && o.trackingTokenExpiresAt < now) {
    return { ok: false, reason: 'EXPIRED' };
  }
  return { ok: true, token, readOnly: trackingReadOnly(o.store) };
}

function parseCursor(raw: string | undefined) {
  if (!raw) return null;
  const m =
    raw.length <= 120
      ? CURSOR.exec(Buffer.from(raw, 'base64url').toString('utf8'))
      : null;
  const at = m ? new Date(m[1]) : null;
  if (!m || !at || Number.isNaN(at.getTime())) {
    throw new BadRequestException('Cursor inválido');
  }
  return { at, id: m[2] };
}
