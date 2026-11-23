import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import type { CartQuote } from './cart-quote';
import {
  consentTexts,
  fulfillmentTerms,
  paymentMethodLabel,
  paymentOptions,
  readPaymentMethods,
  storeOperation,
  validateBuyer,
  withdrawalRight,
  type BuyerFieldError,
  type BuyerInput,
  type CheckoutNotice,
  type FulfillmentMode,
  type ModeOperation,
  type PaymentMethodCode,
  type PaymentOption,
  type StoreOperationInput,
  type WithdrawalRight,
} from './checkout-rules';

/**
 * C3.2 — Cotización final del checkout (`CheckoutQuote`). Pura: recibe lo
 * que el servicio ya leyó (carrito cotizado, tienda, zona que cubre el punto)
 * y devuelve todo lo que el comprador tiene que ver antes de confirmar.
 *
 * No escribe nada, no reserva stock y no crea pedidos. El pedido (C3.3) la
 * vuelve a calcular dentro de su transacción, con los datos leídos ahí, y
 * compara `quoteHash`: si algo cambió, el pedido no se crea y el comprador
 * confirma de nuevo. Es el ÚNICO cálculo de precios del checkout.
 */

export const CHECKOUT_QUOTE_VERSION = 1;

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const money = (d: Prisma.Decimal | null) => (d === null ? null : d.toFixed(2));

export interface CheckoutRequest {
  fulfillment?: FulfillmentMode | null;
  delivery?: {
    lat: number;
    lng: number;
    confirmed: boolean;
    addressText: string;
    apartment?: string;
    instructions?: string;
  } | null;
  paymentMethod?: PaymentMethodCode | null;
  buyer?: BuyerInput | null;
  consent?: { whatsapp: boolean; email: boolean } | null;
  notes?: string;
}

export interface CheckoutZoneMatch {
  zone: {
    id: string;
    name: string;
    fee: Prisma.Decimal;
    minOrderAmount: Prisma.Decimal | null;
    freeShippingFrom: Prisma.Decimal | null;
    etaMinMinutes: number | null;
    etaMaxMinutes: number | null;
  } | null;
  neighborhood: { id: string; name: string } | null;
  reason: 'OUTSIDE_CITY' | 'NEIGHBORHOOD_NOT_COVERED' | 'OUTSIDE_ZONES' | null;
}

export interface CheckoutStoreInput extends StoreOperationInput {
  name: string;
  legalName: string | null;
  published: boolean;
  addressLine: string | null;
  city: string | null;
  region: string | null;
  phone: string | null;
  email: string | null;
  coordinates: { lat: number; lng: number } | null;
  prepTimeMinutes: number | null;
  buyerInstructions: string | null;
  cancellationPolicy: string | null;
  minOrderAmount: Prisma.Decimal | null;
  paymentMethods: unknown;
}

export interface CheckoutContext<L = CartQuote['lines'][number]> {
  demo: boolean;
  now: Date;
  store: CheckoutStoreInput;
  cart: Omit<CartQuote, 'lines'> & { lines: L[] };
  request: CheckoutRequest;
  /** Solo si el comprador eligió delivery y mandó un punto. */
  zoneMatch: CheckoutZoneMatch | null;
  /** Pedidos activos de la tienda (ocupan capacidad). */
  activeOrders: number;
  /**
   * Se pueden confirmar pedidos desde acá: en la vista previa (pedidos de
   * prueba) sí; en la tienda pública, solo con `PUBLIC_CART_ENABLED`.
   */
  ordersEnabled: boolean;
  /** Hay un proveedor de pago online operativo (C3.3: solo el simulado, fuera de producción). */
  onlinePaymentsAvailable?: boolean;
  /** El negocio tiene un programa de beneficios: se ofrece Mi Flikker. */
  loyaltyOffered: boolean;
  /** C5.2 — Las compras online suman sellos (Flikker Pass + opción activa). */
  onlineStamps?: boolean;
}

export type DeliveryStatus =
  | 'NEEDS_ADDRESS'
  | 'NEEDS_CONFIRMATION'
  | 'COVERED'
  | 'NOT_COVERED'
  | 'OUTSIDE_AREA';

export interface CheckoutQuote<L = CartQuote['lines'][number]> {
  version: number;
  demo: boolean;
  /** Todo validado y la confirmación habilitada en este canal. */
  canPlaceOrder: boolean;
  placeOrderLabel: string;
  /** Todo validado: en C3.3, este es el estado que habilita confirmar. */
  ready: boolean;
  quotedAt: string;
  quoteHash: string;
  currency: string;
  cart: Omit<CartQuote, 'lines'> & { lines: L[] };
  store: {
    name: string;
    legalName: string | null;
    published: boolean;
    address: string | null;
    city: string | null;
    region: string | null;
    phone: string | null;
    email: string | null;
    coordinates: { lat: number; lng: number } | null;
    buyerInstructions: string | null;
    cancellationPolicy: string | null;
  };
  operation: {
    accepting: boolean;
    modes: Record<FulfillmentMode, ModeOperation>;
  };
  fulfillment: FulfillmentMode | null;
  pickup: {
    address: string | null;
    hoursToday: { open: string; close: string }[];
    readyInMinutes: number | null;
    instructions: string | null;
  } | null;
  delivery: {
    status: DeliveryStatus;
    neighborhood: { id: string; name: string } | null;
    zone: {
      id: string;
      name: string;
      etaMinMinutes: number | null;
      etaMaxMinutes: number | null;
    } | null;
    fee: string | null;
    freeShippingFrom: string | null;
    freeShippingApplied: boolean;
    missingForFreeShipping: string | null;
    address: {
      text: string;
      apartment: string | null;
      instructions: string | null;
      lat: number;
      lng: number;
    } | null;
  } | null;
  minimum: { amount: string | null; met: boolean; missing: string | null };
  payment: {
    options: PaymentOption[];
    selected: PaymentMethodCode | null;
    selectedLabel: string | null;
  };
  buyer: { valid: boolean; errors: BuyerFieldError[] };
  consent: ReturnType<typeof consentTexts> & {
    whatsappGranted: boolean;
    emailGranted: boolean;
  };
  notes: string | null;
  totals: { subtotal: string; deliveryFee: string; total: string };
  warnings: CheckoutNotice[];
  blockers: CheckoutNotice[];
  legal: {
    withdrawal: WithdrawalRight;
    cancellation: string;
  };
  loyalty: { offered: boolean; onlineStamps: boolean };
}

const DEFAULT_CANCELLATION =
  'Podés cancelar sin costo mientras el comercio no haya aceptado tu pedido. Después, podés pedir la cancelación o la devolución y el comercio te responde.';

export function buildCheckoutQuote<L extends CartQuote['lines'][number]>(
  ctx: CheckoutContext<L>,
): CheckoutQuote<L> {
  const { store, cart, request, now } = ctx;
  const blockers: CheckoutNotice[] = [];
  const warnings: CheckoutNotice[] = [];
  const subtotal = D(cart.subtotal);

  if (ctx.demo) {
    warnings.push({
      code: 'DEMO',
      message:
        'Vista previa: el pedido que confirmes es de prueba. No se cobra ni se le avisa a nadie.',
      step: 'summary',
    });
  }
  if (ctx.demo && !store.published) {
    warnings.push({
      code: 'NOT_PUBLISHED',
      message: 'Tu tienda todavía no está publicada.',
      step: 'summary',
    });
  }

  // 1. Carrito: cada línea recalculada con los precios vigentes.
  if (cart.lines.length === 0) {
    blockers.push({
      code: 'CART_EMPTY',
      message: 'Tu carrito está vacío.',
      step: 'cart',
    });
  } else if (!cart.valid) {
    blockers.push({
      code: 'CART_INVALID',
      message:
        'Hay productos que ya no están disponibles o que hay que revisar.',
      step: 'cart',
    });
  }

  // 2. Operación: pausa, horario general, capacidad.
  const operation = storeOperation(store, now, ctx.activeOrders);
  blockers.push(...operation.blockers);

  // 3. Datos del comprador (solo se validan; nunca se guardan acá).
  let buyer: CheckoutQuote['buyer'];
  if (!request.buyer) {
    buyer = { valid: false, errors: [] };
    blockers.push({
      code: 'BUYER_REQUIRED',
      message: 'Faltan tus datos de contacto.',
      step: 'buyer',
    });
  } else {
    const checked = validateBuyer(request.buyer);
    buyer = checked.ok
      ? { valid: true, errors: [] }
      : { valid: false, errors: checked.errors };
    if (!checked.ok) {
      blockers.push({
        code: 'BUYER_INVALID',
        message: 'Revisá tus datos de contacto.',
        step: 'buyer',
      });
    }
  }

  // 4. Modalidad.
  const fulfillment = request.fulfillment ?? null;
  if (!fulfillment) {
    blockers.push({
      code: 'FULFILLMENT_REQUIRED',
      message: 'Elegí si retirás o te lo enviamos.',
      step: 'fulfillment',
    });
  } else {
    const mode = operation.modes[fulfillment];
    if (!mode.available) {
      blockers.push({
        code: mode.enabled ? 'MODE_CLOSED' : 'MODE_DISABLED',
        message: mode.reason ?? 'Esta modalidad no está disponible.',
        step: 'fulfillment',
      });
    }
  }

  // 5. Dirección, cobertura y envío (solo delivery).
  let delivery: CheckoutQuote['delivery'] = null;
  let zone: CheckoutZoneMatch['zone'] = null;
  if (fulfillment === 'DELIVERY') {
    const point = request.delivery ?? null;
    const address = point
      ? {
          text: point.addressText.trim(),
          apartment: point.apartment?.trim() || null,
          instructions: point.instructions?.trim() || null,
          lat: point.lat,
          lng: point.lng,
        }
      : null;
    let status: DeliveryStatus;
    if (!point) {
      status = 'NEEDS_ADDRESS';
      blockers.push({
        code: 'ADDRESS_REQUIRED',
        message: 'Indicá la dirección de entrega.',
        step: 'address',
      });
    } else if (!point.confirmed) {
      status = 'NEEDS_CONFIRMATION';
      blockers.push({
        code: 'ADDRESS_NEEDS_CONFIRMATION',
        message: 'Confirmá en el mapa el punto exacto de entrega.',
        step: 'address',
      });
    } else if (!ctx.zoneMatch || ctx.zoneMatch.reason === 'OUTSIDE_CITY') {
      status = 'OUTSIDE_AREA';
      blockers.push({
        code: 'OUTSIDE_AREA',
        message: 'Esa dirección queda fuera de la zona de reparto.',
        step: 'address',
      });
    } else if (!ctx.zoneMatch.zone) {
      status = 'NOT_COVERED';
      const nb = ctx.zoneMatch.neighborhood?.name;
      blockers.push({
        code: 'NOT_COVERED',
        message: nb
          ? `No hacemos envíos a ${nb}.`
          : 'No hacemos envíos a esa dirección.',
        step: 'address',
      });
    } else {
      status = 'COVERED';
      zone = ctx.zoneMatch.zone;
    }
    const terms = fulfillmentTerms(subtotal, store.minOrderAmount, zone);
    delivery = {
      status,
      neighborhood: point?.confirmed
        ? (ctx.zoneMatch?.neighborhood ?? null)
        : null,
      zone: zone
        ? {
            id: zone.id,
            name: zone.name,
            etaMinMinutes: zone.etaMinMinutes,
            etaMaxMinutes: zone.etaMaxMinutes,
          }
        : null,
      fee: zone ? money(terms.deliveryFee) : null,
      freeShippingFrom: zone ? money(terms.freeShippingFrom) : null,
      freeShippingApplied: zone ? terms.freeShippingApplied : false,
      missingForFreeShipping: zone ? money(terms.missingForFreeShipping) : null,
      address,
    };
  }

  // 6. Mínimo de compra (el de la tienda y, con delivery, el de la zona).
  const terms = fulfillmentTerms(
    subtotal,
    store.minOrderAmount,
    fulfillment === 'DELIVERY' ? zone : null,
  );
  if (cart.valid && !terms.meetsMinimum) {
    blockers.push({
      code: 'BELOW_MINIMUM',
      message: `El pedido mínimo es de ${currencySymbol(cart.currency)} ${terms.minimum!.toFixed(2)}. Te faltan ${currencySymbol(cart.currency)} ${terms.missingForMinimum!.toFixed(2)}.`,
      step: 'cart',
    });
  }
  if (
    delivery?.status === 'COVERED' &&
    terms.missingForFreeShipping &&
    !terms.freeShippingApplied
  ) {
    warnings.push({
      code: 'FREE_SHIPPING_AVAILABLE',
      message: `Sumando ${currencySymbol(cart.currency)} ${terms.missingForFreeShipping.toFixed(2)} el envío es gratis.`,
      step: 'cart',
    });
  }

  // 7. Medio de pago: solo los que el comercio ofrece para ESTA modalidad.
  const config = readPaymentMethods(store.paymentMethods);
  const options = fulfillment
    ? paymentOptions(config, fulfillment, ctx.onlinePaymentsAvailable ?? false)
    : [];
  const selected = request.paymentMethod ?? null;
  if (fulfillment) {
    if (!options.some((o) => o.selectable)) {
      blockers.push({
        code: 'NO_PAYMENT_METHOD',
        message:
          options.length > 0
            ? 'Esta tienda todavía no tiene un medio de pago disponible para esta modalidad.'
            : 'El comercio todavía no configuró cómo cobrar en esta modalidad.',
        step: 'payment',
      });
    } else if (!selected) {
      blockers.push({
        code: 'PAYMENT_METHOD_REQUIRED',
        message: 'Elegí cómo vas a pagar.',
        step: 'payment',
      });
    } else if (!options.some((o) => o.code === selected && o.selectable)) {
      blockers.push({
        code: 'PAYMENT_METHOD_UNAVAILABLE',
        message: 'Ese medio de pago no está disponible para esta modalidad.',
        step: 'payment',
      });
    }
  }
  const selectedValid = options.some(
    (o) => o.code === selected && o.selectable,
  );

  // 8. Totales exactos.
  const deliveryFee =
    fulfillment === 'DELIVERY' && zone ? terms.deliveryFee : D(0);
  const total = subtotal.plus(deliveryFee);

  const consent = consentTexts(store.name);
  const emailGiven = Boolean(request.buyer?.email?.trim());
  const pickupOp = operation.modes.PICKUP;
  const quote: CheckoutQuote<L> = {
    version: CHECKOUT_QUOTE_VERSION,
    demo: ctx.demo,
    canPlaceOrder: ctx.ordersEnabled && blockers.length === 0,
    placeOrderLabel: !ctx.ordersEnabled
      ? 'Confirmar pedido · Próximamente'
      : ctx.demo
        ? 'Confirmar pedido de prueba'
        : 'Confirmar pedido',
    ready: blockers.length === 0,
    quotedAt: now.toISOString(),
    quoteHash: '',
    currency: cart.currency,
    cart,
    store: {
      name: store.name,
      legalName: store.legalName,
      published: store.published,
      address: store.addressLine,
      city: store.city,
      region: store.region,
      phone: store.phone,
      email: store.email,
      coordinates: store.coordinates,
      buyerInstructions: store.buyerInstructions,
      cancellationPolicy: store.cancellationPolicy,
    },
    operation: { accepting: operation.accepting, modes: operation.modes },
    fulfillment,
    pickup:
      fulfillment === 'PICKUP'
        ? {
            address:
              [store.addressLine, store.city].filter(Boolean).join(', ') ||
              null,
            hoursToday: pickupOp.hoursToday,
            readyInMinutes: store.prepTimeMinutes,
            instructions: store.buyerInstructions,
          }
        : null,
    delivery,
    minimum: {
      amount: money(terms.minimum),
      met: terms.meetsMinimum,
      missing: money(terms.missingForMinimum),
    },
    payment: {
      options,
      selected: selectedValid ? selected : null,
      selectedLabel:
        selectedValid && selected ? paymentMethodLabel(selected) : null,
    },
    buyer,
    consent: {
      ...consent,
      whatsappGranted: request.consent?.whatsapp === true,
      emailGranted: emailGiven && request.consent?.email === true,
    },
    notes: request.notes?.trim() || null,
    totals: {
      subtotal: subtotal.toFixed(2),
      deliveryFee: deliveryFee.toFixed(2),
      total: total.toFixed(2),
    },
    warnings,
    blockers,
    legal: {
      withdrawal: withdrawalRight(now, store.timezone ?? undefined),
      cancellation: store.cancellationPolicy?.trim() || DEFAULT_CANCELLATION,
    },
    loyalty: {
      offered: ctx.loyaltyOffered,
      onlineStamps: ctx.onlineStamps ?? false,
    },
  };
  quote.quoteHash = checkoutQuoteHash(quote);
  return quote;
}

function currencySymbol(currency: string) {
  return currency === 'UYU' ? '$' : currency;
}

/**
 * Huella de lo que se cobra: líneas (producto, variante, adicionales,
 * cantidad, precio), modalidad, zona, envío, medio de pago y total. Sin datos
 * personales. C3.3 la recalcula en la transacción y, si no coincide,
 * responde 409 PRICE_CHANGED con la cotización nueva.
 */
export function checkoutQuoteHash(
  q: Pick<
    CheckoutQuote,
    'currency' | 'cart' | 'fulfillment' | 'delivery' | 'payment' | 'totals'
  >,
): string {
  const canonical = JSON.stringify({
    v: CHECKOUT_QUOTE_VERSION,
    c: q.currency,
    l: q.cart.lines.map((l) => [
      l.productId,
      l.variantName,
      l.options.map((o) => `${o.groupName}:${o.name}:${o.priceDelta}`),
      l.quantity,
      l.unitPrice,
      l.status,
    ]),
    f: q.fulfillment,
    z: q.delivery?.zone?.name ?? null,
    n: q.delivery?.neighborhood?.id ?? null,
    d: q.totals.deliveryFee,
    p: q.payment.selected,
    t: q.totals.total,
  });
  return createHash('sha256').update(canonical).digest('hex');
}
