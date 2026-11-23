import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { isModuleEnabled } from '../commerce-status';
import {
  CHECKOUT_CONSENT_VERSION,
  validateBuyer,
} from '../storefront/checkout-rules';
import {
  StorefrontCheckoutService,
  type StorefrontCheckoutQuote,
} from '../storefront/checkout.service';
import {
  publicCartEnabled,
  type StorefrontMode,
} from '../storefront/storefront-views';
import {
  BUSINESS_FIELDS,
  BUSINESS_OFFLINE,
  STORE_NOT_AVAILABLE,
  StorefrontService,
  type StoreWithBusiness,
} from '../storefront/storefront.service';
import { recordOrderEvent } from './order-events';
import { OrderLifecycleService } from './order-lifecycle.service';
import { ACTIVE_STATUSES, PENDING_STATUSES } from './order-state';
import { decrementStock, type StockItem } from './order-stock';
import { IDEMPOTENCY_KEY_PATTERN, type PlaceOrderDto } from './orders.dto';
import {
  trackingAvailable,
  trackingExpiry,
  trackingToken,
  trackingTokenHash,
} from './tracking-token';
import {
  BuyerSessionInvalid,
  findBuyerSession,
  resolveBuyerCustomer,
} from '../buyer/buyer-identity';

/** Versión de las condiciones comerciales que se muestran al confirmar. */
export const ORDER_TERMS_VERSION = 'commerce-terms-2026-11-v1';
/** Plazo para completar un pago online antes de que el pedido venza. */
export const PAYMENT_WINDOW_MINUTES = 15;
/** Pedidos pendientes simultáneos por celular y tienda (abuso). */
export const MAX_PENDING_PER_PHONE = 3;
const IDEMPOTENCY_SCOPE = 'ORDER_PLACE';
const MAX_ATTEMPTS = 3;

export interface PlacedOrder {
  id: string;
  number: number;
  status: string;
  paymentStatus: string;
  paymentMethod: string;
  fulfillment: string;
  total: string;
  currency: string;
  placedAt: string;
  estimatedReadyAt: string | null;
  test: boolean;
  /**
   * C3.4 — Token del enlace privado de seguimiento (solo viaja en esta
   * respuesta). Null si el seguimiento no está configurado (C3.5).
   */
  trackingToken: string | null;
}

export interface PlaceOrderResult {
  /** true = la misma clave ya había creado este pedido (reintento o doble clic). */
  replayed: boolean;
  order: PlacedOrder;
}

/** Códigos de bloqueo de la cotización que se informan como conflicto propio. */
const BLOCKER_CODES: Record<string, string> = {
  STORE_PAUSED: 'ORDERS_PAUSED',
  ORDERS_PAUSED: 'ORDERS_PAUSED',
  NO_ORDER_HOURS: 'STORE_CLOSED',
  STORE_CLOSED: 'STORE_CLOSED',
  CLOSED_TODAY: 'STORE_CLOSED',
  CAPACITY_FULL: 'CAPACITY_FULL',
  MODE_CLOSED: 'STORE_CLOSED',
  MODE_DISABLED: 'MODE_DISABLED',
  NOT_COVERED: 'NOT_COVERED',
  OUTSIDE_AREA: 'NOT_COVERED',
};

/**
 * C3.3 — Confirmación del pedido (docs/commerce-c3-design.md §3.3 y §5).
 *
 * Todo en UNA transacción (READ COMMITTED + escrituras condicionales):
 *
 *  1. Idempotencia: se reclama `(negocio, ORDER_PLACE, clave)` con un INSERT
 *     al índice único. Dos pedidos con la misma clave se serializan ahí; el
 *     segundo espera al primero y devuelve SU pedido. Misma clave con otro
 *     contenido → 409. Si la transacción falla, la clave tampoco queda.
 *  2. Se bloquea la fila de la tienda (`FOR UPDATE`): los pedidos de una
 *     tienda se confirman de a uno, así la capacidad y el número público son
 *     exactos. Se relee la tienda y se valida que pueda operar.
 *  3. Se recalcula TODO con `StorefrontCheckoutService.quote()` —el mismo
 *     cálculo de C3.2, no un segundo motor de precios— leyendo carrito,
 *     zonas, horarios, pausa y capacidad dentro de la transacción.
 *  4. Si la huella no coincide con la que aceptó el comprador → 409
 *     PRICE_CHANGED con la cotización nueva. Nunca se usa un monto del navegador.
 *  5. Stock: descuento condicional por artículo (demanda sumada, orden
 *     estable). Si uno no alcanza, se revierte todo → 409 OUT_OF_STOCK.
 *  6. Número público, pedido, líneas (snapshot), reservas, evento y outbox.
 *
 * Una falla antes del commit no deja nada: ni pedido, ni reserva, ni clave.
 * Los conflictos de concurrencia de la base (deadlock, serialización) se
 * reintentan hasta 3 veces.
 */
@Injectable()
export class OrderPlacementService {
  private readonly logger = new Logger(OrderPlacementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storefront: StorefrontService,
    private readonly checkout: StorefrontCheckoutService,
    private readonly lifecycle: OrderLifecycleService,
  ) {}

  /** Pedido de prueba desde la vista previa privada (dueño o administrador). */
  async placePreview(
    businessId: string,
    dto: PlaceOrderDto,
    key: string | undefined,
  ) {
    const store = await this.storefront.resolvePreview(businessId);
    return this.place(store, dto, key, 'preview');
  }

  /** Tienda pública: apagada mientras `PUBLIC_CART_ENABLED` sea false (404). */
  async placePublic(
    subdomain: string,
    dto: PlaceOrderDto,
    key: string | undefined,
    /** C5.2 — Token de la sesión de comprador (cookie host-only de la tienda). */
    buyerSessionToken?: string,
  ) {
    if (!publicCartEnabled()) throw new NotFoundException(STORE_NOT_AVAILABLE);
    const store = await this.storefront.resolvePublic(subdomain);
    return this.place(store, dto, key, 'public', undefined, buyerSessionToken);
  }

  async place(
    store: StoreWithBusiness,
    dto: PlaceOrderDto,
    key: string | undefined,
    mode: StorefrontMode,
    now: () => Date = () => new Date(),
    buyerSessionToken?: string,
  ): Promise<PlaceOrderResult> {
    if (!key || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
      throw new BadRequestException(
        'Falta la clave de idempotencia del pedido (encabezado Idempotency-Key).',
      );
    }
    if (dto.website) {
      // Trampa para bots: misma respuesta genérica que un pedido inválido.
      throw new BadRequestException('No pudimos procesar el pedido.');
    }
    const requestHash = placeRequestHash(dto);

    // Vence los pedidos sin respuesta de esta tienda (libera su stock) antes
    // de contar capacidad y stock. Nunca bloquea el pedido si falla.
    await this.lifecycle
      .sweep({ storeId: store.id })
      .catch((error: unknown) => {
        this.logger.warn(
          `Barrido previo falló (tienda ${store.id}): ${String(error)}`,
        );
      });

    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(
          (tx) =>
            this.placeTx(
              tx,
              store,
              dto,
              key,
              requestHash,
              mode,
              now(),
              buyerSessionToken,
            ),
          {
            isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
            maxWait: 15_000,
            timeout: 30_000,
          },
        );
      } catch (error) {
        if (attempt < MAX_ATTEMPTS && isRetryable(error)) {
          await new Promise((r) =>
            setTimeout(r, 25 * attempt + Math.random() * 50),
          );
          continue;
        }
        throw error;
      }
    }
  }

  private async placeTx(
    tx: Prisma.TransactionClient,
    storeIn: StoreWithBusiness,
    dto: PlaceOrderDto,
    key: string,
    requestHash: string,
    mode: StorefrontMode,
    now: Date,
    buyerSessionToken?: string,
  ): Promise<PlaceOrderResult> {
    // 1. Idempotencia persistida.
    const claimed = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO commerce_idempotency_keys (id, business_id, scope, key, request_hash, created_at)
      VALUES (gen_random_uuid(), ${storeIn.businessId}, ${IDEMPOTENCY_SCOPE}, ${key}, ${requestHash}, ${now})
      ON CONFLICT (business_id, scope, key) DO NOTHING
      RETURNING id`;
    if (claimed.length === 0) {
      const previous = await tx.commerceIdempotencyKey.findUnique({
        where: {
          businessId_scope_key: {
            businessId: storeIn.businessId,
            scope: IDEMPOTENCY_SCOPE,
            key,
          },
        },
      });
      if (previous && previous.requestHash !== requestHash) {
        throw new ConflictException({
          statusCode: 409,
          code: 'IDEMPOTENCY_KEY_REUSED',
          message:
            'Esta confirmación ya se usó con otro contenido. Volvé a revisar el pedido.',
        });
      }
      if (previous?.orderId) {
        const order = await tx.commerceOrder.findUniqueOrThrow({
          where: { id: previous.orderId },
        });
        return { replayed: true, order: placedView(order) };
      }
      // La fila existe sin pedido: no puede pasar (se crean juntos). Se reintenta.
      throw new TransientConflict();
    }

    // 2. Tienda bloqueada y releída dentro de la transacción.
    await tx.$queryRaw`SELECT id FROM commerce_stores WHERE id = ${storeIn.id} FOR UPDATE`;
    const store = await tx.commerceStore.findUnique({
      where: { id: storeIn.id },
      include: { business: { select: BUSINESS_FIELDS } },
    });
    if (!store || !storeCanOperate(store, mode)) {
      throw new NotFoundException(STORE_NOT_AVAILABLE);
    }

    // Límite de pedidos pendientes por celular (solo clientes reales).
    const buyer = validateBuyer(dto.buyer ?? {});
    if (mode === 'public' && buyer.ok) {
      const pending = await tx.commerceOrder.count({
        where: {
          storeId: store.id,
          test: false,
          buyerPhoneE164: buyer.value.phoneE164,
          status: { in: [...PENDING_STATUSES] },
        },
      });
      if (pending >= MAX_PENDING_PER_PHONE) {
        throw new HttpException(
          {
            statusCode: 429,
            code: 'TOO_MANY_PENDING',
            message:
              'Ya tenés varios pedidos esperando respuesta en esta tienda. Esperá a que los confirmen.',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    // 3. Recalcular todo con el mismo cálculo del checkout.
    // Capacidad: solo pedidos reales (los de prueba nunca ocupan lugar).
    const activeOrders = await tx.commerceOrder.count({
      where: {
        storeId: store.id,
        test: false,
        status: { in: [...ACTIVE_STATUSES] },
      },
    });
    const quote = await this.checkout.quote(store, dto, mode, now, {
      client: tx,
      activeOrders,
      internal: true,
    });
    if (quote.blockers.length > 0) {
      throw blockedConflict(quote);
    }
    // 4. Precio y condiciones: exactamente lo que el comprador aceptó.
    if (quote.quoteHash !== dto.acceptedQuoteHash) {
      throw new ConflictException({
        statusCode: 409,
        code: 'PRICE_CHANGED',
        message:
          'Algo cambió desde que revisaste el pedido (precio, envío o disponibilidad). Revisá el total nuevo y confirmá otra vez.',
        details: { quote: publicQuote(quote) },
      });
    }
    if (!buyer.ok) throw blockedConflict(quote);

    // C5.2 — Identidad del comprador: SOLO la sesión de comprador de ESTA
    // tienda (OTP verificado). El teléfono del formulario es el contacto del
    // pedido y nunca decide a quién se vincula. Pedido de prueba: nunca.
    let identity: {
      customerId: string;
      flikkerAccountId: string;
      phoneE164: string;
    } | null = null;
    if (mode === 'public' && buyerSessionToken) {
      const session = await findBuyerSession(
        tx,
        buyerSessionToken,
        store.id,
        now,
      );
      if (!session) throw new BuyerSessionInvalid();
      const { customerId } = await resolveBuyerCustomer(tx, {
        businessId: store.businessId,
        flikkerAccountId: session.flikkerAccountId,
        verifiedPhoneE164: session.phoneE164,
        name: buyer.value.name,
        email: buyer.value.email,
      });
      identity = {
        customerId,
        flikkerAccountId: session.flikkerAccountId,
        phoneE164: session.phoneE164,
      };
    }

    // 5. Stock: descuento condicional por artículo, demanda sumada.
    const demand = new Map<string, StockItem>();
    for (const line of quote.cart.lines) {
      if (!line.stock) continue;
      const k = line.stock.variantId
        ? `v:${line.stock.variantId}`
        : `p:${line.stock.productId}`;
      const item = demand.get(k) ?? { key: k, ...line.stock, quantity: 0 };
      item.quantity += line.quantity;
      demand.set(k, item);
    }
    const items = [...demand.values()].sort((a, b) =>
      a.key.localeCompare(b.key),
    );
    const reserved: StockItem[] = [];
    // C3.4 — Un pedido de prueba (vista previa) NUNCA toca el stock real: la
    // cotización ya verificó que alcanza, pero no se descuenta ni se reserva.
    const test = mode === 'preview';
    for (const item of test ? [] : items) {
      const result = await decrementStock(tx, store.id, item);
      if (result === 'insufficient') {
        throw new ConflictException({
          statusCode: 409,
          code: 'OUT_OF_STOCK',
          message:
            'Se agotó algo de tu pedido mientras confirmabas. Revisá el carrito.',
          details: { productId: item.productId },
        });
      }
      if (result === 'ok') reserved.push(item);
    }

    // 6. Número público (fila de la tienda ya bloqueada). Los de prueba
    // tienen su propia numeración: nunca dejan huecos en la de los reales.
    const [{ number }] = test
      ? await tx.$queryRaw<{ number: number }[]>`
          UPDATE commerce_stores SET next_test_order_number = next_test_order_number + 1, updated_at = ${now}
           WHERE id = ${store.id}
          RETURNING next_test_order_number - 1 AS number`
      : await tx.$queryRaw<{ number: number }[]>`
          UPDATE commerce_stores SET next_order_number = next_order_number + 1, updated_at = ${now}
           WHERE id = ${store.id}
          RETURNING next_order_number - 1 AS number`;
    const orderId = randomUUID();

    const method = quote.payment.selected!;
    const online = method === 'MERCADO_PAGO';
    const status = online ? 'PENDING_PAYMENT' : 'PENDING_ACCEPTANCE';
    const expiresAt = new Date(
      now.getTime() +
        (online ? PAYMENT_WINDOW_MINUTES : store.acceptanceTimeoutMinutes) *
          60_000,
    );
    const consentGranted =
      quote.consent.whatsappGranted || quote.consent.emailGranted;
    const fulfillment = quote.fulfillment!;
    const delivery = quote.delivery;

    const order = await tx.commerceOrder.create({
      data: {
        id: orderId,
        businessId: store.businessId,
        storeId: store.id,
        number: Number(number),
        test,
        trackingTokenHash: trackingAvailable()
          ? trackingTokenHash(trackingToken(orderId, 1))
          : null,
        trackingTokenVersion: 1,
        trackingTokenExpiresAt: trackingExpiry(now),
        idempotencyKey: key,
        quoteHash: quote.quoteHash,
        status,
        paymentStatus: 'PENDING',
        paymentMethod: method,
        fulfillment,
        customerId: identity?.customerId ?? null,
        flikkerAccountId: identity?.flikkerAccountId ?? null,
        buyerLinkedAt: identity ? now : null,
        // C5.4 — Quién compra, fijo desde ahora (un trigger impide cambiarlo).
        // Con sesión, el celular VERIFICADO de la cuenta; sin sesión, el que
        // la persona declaró como suyo (nunca se deduce del contacto si el
        // pedido es para otra persona).
        orderedFor: buyer.value.orderedFor,
        purchaserPhoneE164: identity
          ? identity.phoneE164
          : buyer.value.purchaserPhoneE164,
        buyerName: buyer.value.name,
        buyerPhoneE164: buyer.value.phoneE164,
        buyerEmail: buyer.value.email,
        deliveryAddress:
          fulfillment === 'DELIVERY' && delivery?.address
            ? ({
                text: delivery.address.text,
                apartment: delivery.address.apartment,
                instructions: delivery.address.instructions,
                lat: delivery.address.lat,
                lng: delivery.address.lng,
                neighborhood: delivery.neighborhood,
                zone: delivery.zone
                  ? {
                      id: delivery.zone.id,
                      name: delivery.zone.name,
                      fee: delivery.fee,
                      etaMinMinutes: delivery.zone.etaMinMinutes,
                      etaMaxMinutes: delivery.zone.etaMaxMinutes,
                      freeShippingApplied: delivery.freeShippingApplied,
                    }
                  : null,
              } satisfies Prisma.InputJsonValue)
            : Prisma.JsonNull,
        buyerNotes: quote.notes,
        currency: quote.currency,
        subtotal: quote.totals.subtotal,
        deliveryFee: quote.totals.deliveryFee,
        total: quote.totals.total,
        pricingVersion: 1,
        storeSnapshot: {
          name: quote.store.name,
          legalName: quote.store.legalName,
          phone: quote.store.phone,
          email: quote.store.email,
          address: quote.store.address,
          city: quote.store.city,
          pickupInstructions: quote.pickup?.instructions ?? null,
          cancellationPolicy: quote.legal.cancellation,
        },
        termsVersion: ORDER_TERMS_VERSION,
        withdrawal: quote.legal.withdrawal as unknown as Prisma.InputJsonValue,
        promoConsent: consentGranted
          ? {
              whatsapp: quote.consent.whatsappGranted,
              email: quote.consent.emailGranted,
            }
          : Prisma.JsonNull,
        consentVersion: consentGranted ? CHECKOUT_CONSENT_VERSION : null,
        placedAt: now,
        expiresAt,
        estimatedReadyAt: store.prepTimeMinutes
          ? new Date(now.getTime() + store.prepTimeMinutes * 60_000)
          : null,
        items: {
          create: quote.cart.lines.map((line, position) => {
            const s = line.snapshot!;
            return {
              businessId: store.businessId,
              position,
              productId: s.productId,
              variantId: s.variant?.id ?? null,
              productName: s.productName,
              variantName: s.variant?.name ?? null,
              sku: s.variant?.sku ?? null,
              options: s.options as unknown as Prisma.InputJsonValue,
              basePrice: s.basePrice,
              optionsTotal: s.optionsTotal,
              unitPrice: s.unitPrice,
              quantity: s.quantity,
              lineTotal: s.total,
              snapshot: s as unknown as Prisma.InputJsonValue,
            };
          }),
        },
        reservations: {
          create: reserved.map((item) => ({
            businessId: store.businessId,
            storeId: store.id,
            productId: item.productId,
            variantId: item.variantId,
            quantity: item.quantity,
            status: 'ACTIVE' as const,
            expiresAt,
          })),
        },
        ...(online
          ? {
              payments: {
                create: {
                  businessId: store.businessId,
                  provider: 'SIMULATED' as const,
                  status: 'PENDING' as const,
                  amount: quote.totals.total,
                  currency: quote.currency,
                },
              },
            }
          : {}),
      },
    });

    await recordOrderEvent(
      tx,
      order,
      {
        type: 'order_created',
        actorType: 'BUYER',
        toStatus: status,
        paymentTo: 'PENDING',
        metadata: {
          channel: mode,
          lines: quote.cart.lines.length,
          reservedUnits: reserved.reduce((n, r) => n + r.quantity, 0),
        },
      },
      now,
    );

    await tx.commerceIdempotencyKey.update({
      where: {
        businessId_scope_key: {
          businessId: store.businessId,
          scope: IDEMPOTENCY_SCOPE,
          key,
        },
      },
      data: { orderId: order.id },
    });

    // Log sin datos personales.
    this.logger.log(
      `Pedido creado orderId=${order.id} storeId=${store.id} number=${order.number} test=${order.test}`,
    );
    return { replayed: false, order: placedView(order) };
  }
}

class TransientConflict extends Error {
  constructor() {
    super('transient idempotency conflict');
  }
}

function isRetryable(error: unknown): boolean {
  if (error instanceof TransientConflict) return true;
  if (error instanceof HttpException) return false;
  const e = error as {
    code?: string;
    message?: string;
    meta?: { code?: string };
  };
  if (e?.code === 'P2034' || e?.code === 'P2028') return true;
  const text = `${e?.meta?.code ?? ''} ${e?.message ?? ''}`;
  return /40P01|40001|deadlock detected|could not serialize/i.test(text);
}

/** Mismas reglas que resolver la tienda, releídas dentro de la transacción. */
function storeCanOperate(store: StoreWithBusiness, mode: StorefrontMode) {
  if (
    !store.business.isActive ||
    BUSINESS_OFFLINE.includes(store.business.status)
  ) {
    return false;
  }
  // Pública: publicada. Vista previa: módulo encendido (pedidos de prueba).
  return mode === 'public'
    ? store.status === 'ACTIVE'
    : isModuleEnabled(store.status);
}

function blockedConflict(quote: StorefrontCheckoutQuote) {
  const first = quote.blockers[0];
  // Una línea que dejó de estar disponible (sin stock, agotada hoy, pausada)
  // mientras se confirmaba: se informa como "se agotó".
  const outOfStock =
    first?.code === 'CART_INVALID' &&
    quote.cart.lines.some((l) => l.status === 'UNAVAILABLE') &&
    quote.cart.lines.every(
      (l) => l.status === 'OK' || l.status === 'UNAVAILABLE',
    );
  const code = outOfStock
    ? 'OUT_OF_STOCK'
    : (BLOCKER_CODES[first?.code ?? ''] ?? first?.code ?? 'CHECKOUT_BLOCKED');
  return new ConflictException({
    statusCode: 409,
    code,
    message: outOfStock
      ? 'Se agotó algo de tu pedido mientras confirmabas. Revisá el carrito.'
      : (first?.message ?? 'No se puede confirmar el pedido.'),
    details: { blockers: quote.blockers, quote: publicQuote(quote) },
  });
}

/** La cotización sin los campos internos de las líneas. */
function publicQuote(quote: StorefrontCheckoutQuote) {
  return {
    ...quote,
    cart: {
      ...quote.cart,
      lines: quote.cart.lines.map((line) => {
        const copy = { ...line };
        delete copy.snapshot;
        delete copy.stock;
        return copy;
      }),
    },
  };
}

function placedView(order: {
  id: string;
  number: number;
  status: string;
  paymentStatus: string;
  paymentMethod: string;
  fulfillment: string;
  total: Prisma.Decimal;
  currency: string;
  placedAt: Date;
  estimatedReadyAt: Date | null;
  test: boolean;
  trackingTokenVersion: number;
}): PlacedOrder {
  return {
    id: order.id,
    number: order.number,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    fulfillment: order.fulfillment,
    total: order.total.toFixed(2),
    currency: order.currency,
    placedAt: order.placedAt.toISOString(),
    estimatedReadyAt: order.estimatedReadyAt?.toISOString() ?? null,
    test: order.test,
    trackingToken: trackingAvailable()
      ? trackingToken(order.id, order.trackingTokenVersion)
      : null,
  };
}

/**
 * Huella del contenido del pedido (para la idempotencia): elecciones, datos
 * de contacto normalizados, consentimiento, notas y la cotización aceptada.
 * Misma clave con otra huella = otro pedido con una clave reutilizada → 409.
 */
export function placeRequestHash(dto: PlaceOrderDto): string {
  const buyer = validateBuyer(dto.buyer ?? {});
  const canonical = JSON.stringify({
    l: dto.lines.map((l) => [
      l.productId,
      l.variantId ?? null,
      [...(l.optionIds ?? [])].sort(),
      l.quantity,
    ]),
    f: dto.fulfillment ?? null,
    d: dto.delivery
      ? [
          Number(dto.delivery.lat.toFixed(6)),
          Number(dto.delivery.lng.toFixed(6)),
          dto.delivery.confirmed,
          dto.delivery.addressText.trim(),
          dto.delivery.apartment?.trim() ?? '',
          dto.delivery.instructions?.trim() ?? '',
        ]
      : null,
    p: dto.paymentMethod ?? null,
    b: buyer.ok
      ? [
          buyer.value.name,
          buyer.value.phoneE164,
          buyer.value.email,
          buyer.value.orderedFor,
          buyer.value.purchaserPhoneE164,
        ]
      : [
          dto.buyer?.name ?? '',
          dto.buyer?.phone ?? '',
          dto.buyer?.email ?? '',
          dto.buyer?.orderedFor ?? '',
          dto.buyer?.purchaserPhone ?? '',
        ],
    c: dto.consent ? [dto.consent.whatsapp, dto.consent.email] : null,
    n: dto.notes?.trim() ?? '',
    q: dto.acceptedQuoteHash,
  });
  return createHash('sha256').update(canonical).digest('hex');
}
