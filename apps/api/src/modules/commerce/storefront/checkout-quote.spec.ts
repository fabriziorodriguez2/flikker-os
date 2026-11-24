import { Prisma } from '@prisma/client';
import type { CartQuote } from './cart-quote';
import {
  buildCheckoutQuote,
  type CheckoutContext,
  type CheckoutStoreInput,
  type CheckoutZoneMatch,
} from './checkout-quote';

const D = (v: string) => new Prisma.Decimal(v);
// Lunes 16/11/2026 a las 12:00 en Montevideo (UTC-3): abierto.
const NOON = new Date('2026-11-16T12:00:00-03:00');

const line = (over: Partial<CartQuote['lines'][number]> = {}) => ({
  key: '0',
  productId: 'p1',
  slug: 'hamburguesa',
  status: 'OK' as const,
  name: 'Hamburguesa',
  variantName: 'Doble',
  options: [{ groupName: 'Extras', name: 'Panceta', priceDelta: '60.00' }],
  quantity: 2,
  unitPrice: '530.00',
  total: '1060.00',
  currency: 'UYU',
  errors: [],
  ...over,
});

function cart(over: Partial<CartQuote> = {}): CartQuote {
  return {
    currency: 'UYU',
    lines: [line()],
    subtotal: '1060.00',
    itemCount: 2,
    valid: true,
    limits: { maxLines: 30, maxUnits: 200, maxPerLine: 99 },
    ...over,
  };
}

function store(over: Partial<CheckoutStoreInput> = {}): CheckoutStoreInput {
  return {
    name: 'Café La Esquina',
    legalName: 'La Esquina SRL',
    published: true,
    status: 'ACTIVE',
    ordersPausedAt: null,
    ordersPausedUntil: null,
    ordersPausedReason: null,
    pickupEnabled: true,
    deliveryEnabled: true,
    orderHours: { mon: [{ open: '09:00', close: '23:00' }] },
    pickupHours: null,
    deliveryHours: null,
    closedDates: null,
    timezone: 'America/Montevideo',
    maxConcurrentOrders: null,
    addressLine: 'Avenida Brasil 2500',
    city: 'Montevideo',
    region: 'Montevideo',
    phone: '+59829001234',
    email: 'hola@laesquina.uy',
    coordinates: { lat: -34.91, lng: -56.15 },
    prepTimeMinutes: 20,
    buyerInstructions: 'Retirás por la puerta lateral.',
    cancellationPolicy: null,
    minOrderAmount: null,
    paymentMethods: {
      pickup: ['CASH_ON_PICKUP'],
      delivery: ['CASH_ON_DELIVERY', 'MERCADO_PAGO'],
    },
    ...over,
  };
}

const POCITOS: CheckoutZoneMatch = {
  neighborhood: { id: 'mvd-08', name: 'Pocitos' },
  reason: null,
  zone: {
    id: 'z1',
    name: 'Pocitos',
    fee: D('80.00'),
    minOrderAmount: D('400.00'),
    freeShippingFrom: D('1500.00'),
    etaMinMinutes: 30,
    etaMaxMinutes: 45,
  },
};

const BUYER = { name: 'Ana Pérez', phone: '099 123 456', orderedFor: 'SELF' };
const POINT = {
  lat: -34.9089,
  lng: -56.1505,
  confirmed: true,
  addressText: 'Benito Blanco 1000',
};

function quote(over: Partial<CheckoutContext> = {}) {
  return buildCheckoutQuote({
    demo: true,
    now: NOON,
    store: store(),
    cart: cart(),
    request: {},
    zoneMatch: null,
    activeOrders: 0,
    ordersEnabled: false,
    loyaltyOffered: false,
    ...over,
  });
}

const codes = (q: ReturnType<typeof quote>) => q.blockers.map((b) => b.code);

describe('cotización final del checkout', () => {
  it('compra como invitado con retiro: lista; confirmar depende del canal', () => {
    const q = quote({
      request: {
        buyer: BUYER,
        fulfillment: 'PICKUP',
        paymentMethod: 'CASH_ON_PICKUP',
      },
    });
    expect(q.blockers).toEqual([]);
    expect(q.ready).toBe(true);
    // Tienda pública con el carrito apagado: lista, pero sin poder confirmar.
    expect(q.canPlaceOrder).toBe(false);
    expect(q.placeOrderLabel).toBe('Confirmar pedido · Próximamente');
    // Vista previa (C3.3): el mismo pedido se puede confirmar como prueba.
    const preview = quote({
      ordersEnabled: true,
      request: {
        buyer: BUYER,
        fulfillment: 'PICKUP',
        paymentMethod: 'CASH_ON_PICKUP',
      },
    });
    expect(preview.canPlaceOrder).toBe(true);
    expect(preview.placeOrderLabel).toBe('Confirmar pedido de prueba');
    expect(preview.quoteHash).toBe(q.quoteHash);
    expect(q.totals).toEqual({
      subtotal: '1060.00',
      deliveryFee: '0.00',
      total: '1060.00',
    });
    expect(q.pickup).toMatchObject({
      address: 'Avenida Brasil 2500, Montevideo',
      readyInMinutes: 20,
      instructions: 'Retirás por la puerta lateral.',
    });
    expect(q.payment.selectedLabel).toBe('Efectivo al retirar');
    expect(q.store).toMatchObject({
      legalName: 'La Esquina SRL',
      phone: '+59829001234',
    });
    expect(q.quoteHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('dice qué falta en cada paso (comprador, modalidad)', () => {
    const q = quote();
    expect(q.blockers.map((b) => [b.code, b.step])).toEqual([
      ['BUYER_REQUIRED', 'buyer'],
      ['FULFILLMENT_REQUIRED', 'fulfillment'],
    ]);
    const bad = quote({
      request: { buyer: { name: 'A', phone: '12', orderedFor: 'SELF' } },
    });
    expect(codes(bad)).toContain('BUYER_INVALID');
    expect(bad.buyer.errors.map((e) => e.field)).toEqual(['name', 'phone']);
  });

  it('delivery dentro de cobertura: tarifa del barrio y total exacto', () => {
    const q = quote({
      request: {
        buyer: BUYER,
        fulfillment: 'DELIVERY',
        delivery: POINT,
        paymentMethod: 'CASH_ON_DELIVERY',
      },
      zoneMatch: POCITOS,
    });
    expect(q.blockers).toEqual([]);
    expect(q.delivery).toMatchObject({
      status: 'COVERED',
      neighborhood: { name: 'Pocitos' },
      zone: { name: 'Pocitos', etaMinMinutes: 30, etaMaxMinutes: 45 },
      fee: '80.00',
      freeShippingFrom: '1500.00',
      missingForFreeShipping: '440.00',
    });
    expect(q.totals).toEqual({
      subtotal: '1060.00',
      deliveryFee: '80.00',
      total: '1140.00',
    });
    expect(q.warnings.map((w) => w.code)).toContain('FREE_SHIPPING_AVAILABLE');
  });

  it('envío gratis al alcanzar el monto del barrio', () => {
    const q = quote({
      cart: cart({ subtotal: '1590.00' }),
      request: {
        buyer: BUYER,
        fulfillment: 'DELIVERY',
        delivery: POINT,
        paymentMethod: 'CASH_ON_DELIVERY',
      },
      zoneMatch: POCITOS,
    });
    expect(q.delivery).toMatchObject({
      fee: '0.00',
      freeShippingApplied: true,
    });
    expect(q.totals.total).toBe('1590.00');
  });

  it('pedido mínimo del barrio', () => {
    const q = quote({
      cart: cart({ subtotal: '350.50' }),
      request: {
        buyer: BUYER,
        fulfillment: 'DELIVERY',
        delivery: POINT,
        paymentMethod: 'CASH_ON_DELIVERY',
      },
      zoneMatch: POCITOS,
    });
    expect(q.blockers[0]).toMatchObject({
      code: 'BELOW_MINIMUM',
      message: 'El pedido mínimo es de $ 400.00. Te faltan $ 49.50.',
      step: 'cart',
    });
    expect(q.ready).toBe(false);
  });

  it('fuera de cobertura, fuera de la ciudad y punto sin confirmar', () => {
    const base = {
      buyer: BUYER,
      fulfillment: 'DELIVERY' as const,
      paymentMethod: 'CASH_ON_DELIVERY' as const,
    };
    const notCovered = quote({
      request: { ...base, delivery: POINT },
      zoneMatch: {
        neighborhood: { id: 'mvd-16', name: 'Carrasco' },
        reason: 'NEIGHBORHOOD_NOT_COVERED',
        zone: null,
      },
    });
    expect(notCovered.blockers[0]).toMatchObject({
      code: 'NOT_COVERED',
      message: 'No hacemos envíos a Carrasco.',
    });
    expect(notCovered.totals.deliveryFee).toBe('0.00');
    expect(notCovered.delivery?.fee).toBeNull();

    const outside = quote({
      request: { ...base, delivery: POINT },
      zoneMatch: { neighborhood: null, reason: 'OUTSIDE_CITY', zone: null },
    });
    expect(codes(outside)).toEqual(['OUTSIDE_AREA']);

    // Aproximado sin confirmar: nunca se cotiza como cubierto, aunque haya zona.
    const unconfirmed = quote({
      request: { ...base, delivery: { ...POINT, confirmed: false } },
      zoneMatch: POCITOS,
    });
    expect(codes(unconfirmed)).toEqual(['ADDRESS_NEEDS_CONFIRMATION']);
    expect(unconfirmed.delivery?.status).toBe('NEEDS_CONFIRMATION');
    expect(unconfirmed.delivery?.neighborhood).toBeNull();

    expect(codes(quote({ request: base }))).toEqual(['ADDRESS_REQUIRED']);
  });

  it('medios de pago: solo los de la modalidad elegida', () => {
    // Efectivo al retirar no existe en delivery.
    const wrong = quote({
      request: {
        buyer: BUYER,
        fulfillment: 'DELIVERY',
        delivery: POINT,
        paymentMethod: 'CASH_ON_PICKUP',
      },
      zoneMatch: POCITOS,
    });
    expect(codes(wrong)).toEqual(['PAYMENT_METHOD_UNAVAILABLE']);
    expect(wrong.payment.options.map((o) => o.code)).toEqual([
      'CASH_ON_DELIVERY',
      'MERCADO_PAGO',
    ]);
    // Mercado Pago figura, pero no se puede elegir (C4).
    const mp = quote({
      request: {
        buyer: BUYER,
        fulfillment: 'DELIVERY',
        delivery: POINT,
        paymentMethod: 'MERCADO_PAGO',
      },
      zoneMatch: POCITOS,
    });
    expect(codes(mp)).toEqual(['PAYMENT_METHOD_UNAVAILABLE']);
    expect(mp.payment.selected).toBeNull();
    // Solo Mercado Pago configurado para retiro: no hay medio disponible.
    const onlyMp = quote({
      store: store({ paymentMethods: { pickup: ['MERCADO_PAGO'] } }),
      request: { buyer: BUYER, fulfillment: 'PICKUP' },
    });
    expect(codes(onlyMp)).toEqual(['NO_PAYMENT_METHOD']);
    // Sin configurar: tampoco se inventa uno.
    const none = quote({
      store: store({ paymentMethods: null }),
      request: { buyer: BUYER, fulfillment: 'PICKUP' },
    });
    expect(none.blockers[0].message).toBe(
      'El comercio todavía no configuró cómo cobrar en esta modalidad.',
    );
  });

  it('carrito con productos agotados o quitados no deja avanzar', () => {
    const q = quote({
      cart: cart({
        valid: false,
        subtotal: '0.00',
        lines: [line({ status: 'UNAVAILABLE', total: null })],
      }),
      request: {
        buyer: BUYER,
        fulfillment: 'PICKUP',
        paymentMethod: 'CASH_ON_PICKUP',
      },
    });
    expect(codes(q)).toEqual(['CART_INVALID']);
    expect(
      codes(
        quote({ cart: cart({ lines: [], valid: false, subtotal: '0.00' }) }),
      )[0],
    ).toBe('CART_EMPTY');
  });

  it('tienda pausada, fuera de horario o modalidad deshabilitada', () => {
    const ready = {
      buyer: BUYER,
      fulfillment: 'PICKUP' as const,
      paymentMethod: 'CASH_ON_PICKUP' as const,
    };
    expect(
      codes(
        quote({
          store: store({ ordersPausedAt: new Date('2026-11-16T14:00:00Z') }),
          request: ready,
        }),
      ),
    ).toEqual(['ORDERS_PAUSED']);
    expect(
      codes(
        quote({ now: new Date('2026-11-16T23:30:00-03:00'), request: ready }),
      ),
    ).toEqual(['STORE_CLOSED', 'MODE_CLOSED']);
    expect(
      codes(quote({ store: store({ pickupEnabled: false }), request: ready })),
    ).toEqual(['MODE_DISABLED']);
  });

  it('el consentimiento promocional es opcional, por canal, y no cambia el pedido', () => {
    const base = {
      buyer: BUYER,
      fulfillment: 'PICKUP' as const,
      paymentMethod: 'CASH_ON_PICKUP' as const,
    };
    const without = quote({ request: base });
    const withIt = quote({
      request: { ...base, consent: { whatsapp: true, email: true } },
    });
    expect(without.consent).toMatchObject({
      whatsappGranted: false,
      emailGranted: false,
      whatsapp:
        'Quiero recibir novedades y promociones de Café La Esquina por WhatsApp.',
    });
    // Sin email, la casilla de email no puede quedar marcada.
    expect(withIt.consent).toMatchObject({
      whatsappGranted: true,
      emailGranted: false,
    });
    expect(withIt.ready).toBe(true);
    // Mismo pedido, mismo total y misma huella: el consentimiento no es parte del cobro.
    expect(withIt.totals).toEqual(without.totals);
    expect(withIt.quoteHash).toBe(without.quoteHash);
  });

  it('la huella cambia si cambia el precio, el envío o el medio de pago', () => {
    const req = {
      buyer: BUYER,
      fulfillment: 'DELIVERY' as const,
      delivery: POINT,
      paymentMethod: 'CASH_ON_DELIVERY' as const,
    };
    const a = quote({ request: req, zoneMatch: POCITOS });
    const pricier = quote({
      request: req,
      zoneMatch: POCITOS,
      cart: cart({
        subtotal: '1100.00',
        lines: [line({ unitPrice: '550.00', total: '1100.00' })],
      }),
    });
    const fee = quote({
      request: req,
      zoneMatch: { ...POCITOS, zone: { ...POCITOS.zone!, fee: D('90.00') } },
    });
    expect(new Set([a.quoteHash, pricier.quoteHash, fee.quoteHash]).size).toBe(
      3,
    );
    // Los datos personales no forman parte de la huella.
    const otherBuyer = quote({
      request: {
        ...req,
        buyer: { name: 'Otra', phone: '098 765 432', orderedFor: 'SELF' },
      },
      zoneMatch: POCITOS,
    });
    expect(otherBuyer.quoteHash).toBe(a.quoteHash);
  });

  it('informa el derecho de arrepentimiento según la fecha', () => {
    expect(quote().legal.withdrawal.days).toBe(5);
    expect(
      quote({ now: new Date('2027-01-04T12:00:00-03:00') }).legal.withdrawal,
    ).toMatchObject({ days: 10, dayKind: 'CORRIDOS', buttonRequired: true });
    expect(quote().legal.cancellation).toContain(
      'mientras el comercio no haya aceptado',
    );
  });

  it('vista previa: avisa que es una demostración', () => {
    const q = quote({ store: store({ published: false }) });
    expect(q.warnings.map((w) => w.code)).toEqual(['DEMO', 'NOT_PUBLISHED']);
    expect(quote({ demo: false }).warnings).toEqual([]);
  });
});
