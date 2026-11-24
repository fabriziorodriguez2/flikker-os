import { Prisma } from '@prisma/client';
import {
  capacityAvailable,
  fulfillmentTerms,
  isOpenAt,
  localNow,
  nextOpening,
  normalizeBuyerPhone,
  ordersPaused,
  paymentOptions,
  readPaymentMethods,
  storeOperation,
  validateBuyer,
  validatePaymentMethods,
  withdrawalRight,
  type StoreOperationInput,
} from './checkout-rules';

const D = (v: string | number) => new Prisma.Decimal(v);
const TZ = 'America/Montevideo';
// Montevideo es UTC-3 todo el año.
const at = (local: string) => new Date(`${local}-03:00`);

const HOURS = {
  mon: [
    { open: '11:00', close: '15:00' },
    { open: '19:00', close: '23:00' },
  ],
  tue: [{ open: '11:00', close: '15:00' }],
  fri: [{ open: '20:00', close: '02:00' }],
};

function store(over: Partial<StoreOperationInput> = {}): StoreOperationInput {
  return {
    status: 'ACTIVE',
    ordersPausedAt: null,
    ordersPausedUntil: null,
    ordersPausedReason: null,
    pickupEnabled: true,
    deliveryEnabled: true,
    orderHours: HOURS,
    pickupHours: null,
    deliveryHours: null,
    closedDates: null,
    timezone: TZ,
    maxConcurrentOrders: null,
    ...over,
  };
}

describe('medios de pago por modalidad (D1)', () => {
  it('acepta una configuración válida y descarta duplicados', () => {
    const r = validatePaymentMethods({
      pickup: ['CASH_ON_PICKUP', 'CASH_ON_PICKUP', 'MERCADO_PAGO'],
      delivery: ['CASH_ON_DELIVERY'],
    });
    expect(r).toEqual({
      ok: true,
      value: {
        pickup: ['CASH_ON_PICKUP', 'MERCADO_PAGO'],
        delivery: ['CASH_ON_DELIVERY'],
      },
    });
  });

  it('no deja ofrecer efectivo al recibir en retiro ni al retirar en delivery', () => {
    expect(validatePaymentMethods({ pickup: ['CASH_ON_DELIVERY'] })).toEqual({
      ok: false,
      message: 'El efectivo al recibir solo se puede ofrecer para delivery.',
    });
    expect(validatePaymentMethods({ delivery: ['CASH_ON_PICKUP'] })).toEqual({
      ok: false,
      message: 'El efectivo al retirar solo se puede ofrecer para retiro.',
    });
    expect(validatePaymentMethods({ pickup: ['BITCOIN'] }).ok).toBe(false);
    expect(validatePaymentMethods({ pickup: [], other: [] }).ok).toBe(false);
  });

  it('la lectura tolerante limpia lo que no corresponde', () => {
    expect(
      readPaymentMethods({
        pickup: ['CASH_ON_DELIVERY', 'CASH_ON_PICKUP', 7],
        delivery: 'x',
      }),
    ).toEqual({ pickup: ['CASH_ON_PICKUP'], delivery: [] });
    expect(readPaymentMethods(null)).toBeNull();
  });

  it('el comprador ve solo los de su modalidad; Mercado Pago figura como próximamente', () => {
    const config = {
      pickup: ['CASH_ON_PICKUP' as const],
      delivery: ['CASH_ON_DELIVERY' as const, 'MERCADO_PAGO' as const],
    };
    expect(paymentOptions(config, 'PICKUP').map((o) => o.code)).toEqual([
      'CASH_ON_PICKUP',
    ]);
    const delivery = paymentOptions(config, 'DELIVERY');
    expect(delivery.map((o) => [o.code, o.selectable])).toEqual([
      ['CASH_ON_DELIVERY', true],
      ['MERCADO_PAGO', false],
    ]);
    expect(delivery[1].description).toBe('Próximamente en esta tienda.');
    expect(paymentOptions(config, 'DELIVERY', true)[1].selectable).toBe(true);
    // Sin configurar: no se adivina ningún medio.
    expect(paymentOptions(null, 'PICKUP')).toEqual([]);
  });
});

describe('horarios', () => {
  it('abierto dentro de una franja y cerrado entre franjas', () => {
    // 2026-11-16 es lunes.
    expect(isOpenAt(HOURS, [], localNow(at('2026-11-16T12:00:00'), TZ))).toBe(
      true,
    );
    expect(isOpenAt(HOURS, [], localNow(at('2026-11-16T16:00:00'), TZ))).toBe(
      false,
    );
    expect(isOpenAt(null, [], localNow(at('2026-11-16T12:00:00'), TZ))).toBe(
      null,
    );
  });

  it('respeta franjas que cruzan la medianoche y los días cerrados', () => {
    // Viernes 20/11 20:00 → sábado 02:00.
    expect(isOpenAt(HOURS, [], localNow(at('2026-11-21T01:30:00'), TZ))).toBe(
      true,
    );
    // Si el viernes está cerrado, tampoco sigue abierto el sábado de madrugada.
    expect(
      isOpenAt(HOURS, ['2026-11-20'], localNow(at('2026-11-21T01:30:00'), TZ)),
    ).toBe(false);
    expect(
      isOpenAt(HOURS, ['2026-11-16'], localNow(at('2026-11-16T12:00:00'), TZ)),
    ).toBe(false);
  });

  it('dice cuándo vuelve a abrir', () => {
    const l = (s: string) => localNow(at(s), TZ);
    expect(nextOpening(HOURS, [], l('2026-11-16T16:00:00'))).toBe(
      'hoy a las 19:00',
    );
    expect(nextOpening(HOURS, [], l('2026-11-16T23:30:00'))).toBe(
      'mañana a las 11:00',
    );
    expect(nextOpening(HOURS, ['2026-11-17'], l('2026-11-16T23:30:00'))).toBe(
      'el viernes a las 20:00',
    );
    expect(nextOpening({}, [], l('2026-11-16T23:30:00'))).toBeNull();
  });
});

describe('operación de la tienda', () => {
  const lunesMediodia = at('2026-11-16T12:00:00');

  it('abierta: recibe pedidos y las dos modalidades están disponibles', () => {
    const op = storeOperation(store(), lunesMediodia);
    expect(op.accepting).toBe(true);
    expect(op.modes.PICKUP.available).toBe(true);
    expect(op.modes.DELIVERY.available).toBe(true);
  });

  it('fuera de horario explica cuándo vuelve a recibir', () => {
    const op = storeOperation(store(), at('2026-11-16T16:00:00'));
    expect(op.accepting).toBe(false);
    expect(op.blockers[0]).toMatchObject({
      code: 'STORE_CLOSED',
      message:
        'El comercio no está recibiendo pedidos en este horario. Vuelve a recibir hoy a las 19:00.',
    });
  });

  it('día cerrado excepcional', () => {
    const op = storeOperation(
      store({ closedDates: ['2026-11-16'] }),
      lunesMediodia,
    );
    expect(op.blockers.map((b) => b.code)).toEqual(['CLOSED_TODAY']);
  });

  it('tienda pausada y recepción pausada (con y sin fin)', () => {
    expect(
      storeOperation(store({ status: 'PAUSED' }), lunesMediodia).blockers[0]
        .code,
    ).toBe('STORE_PAUSED');
    const pausedForAWhile = store({
      ordersPausedAt: at('2026-11-16T11:30:00'),
      ordersPausedUntil: at('2026-11-16T12:30:00'),
      ordersPausedReason: 'Estamos con mucha demanda.',
    });
    const op = storeOperation(pausedForAWhile, lunesMediodia);
    expect(op.blockers[0]).toMatchObject({
      code: 'ORDERS_PAUSED',
      message:
        'El comercio pausó la recepción de pedidos hasta las 12:30. Estamos con mucha demanda.',
    });
    // Vencida la pausa, vuelve a recibir solo.
    expect(
      storeOperation(pausedForAWhile, at('2026-11-16T12:31:00')).accepting,
    ).toBe(true);
    expect(
      ordersPaused(
        { ordersPausedAt: lunesMediodia, ordersPausedUntil: null },
        at('2026-12-31T00:00:00'),
      ),
    ).toBe(true);
  });

  it('modalidad deshabilitada o con su propio horario cerrado', () => {
    const op = storeOperation(
      store({
        pickupEnabled: false,
        deliveryHours: { mon: [{ open: '19:00', close: '23:00' }] },
      }),
      lunesMediodia,
    );
    expect(op.modes.PICKUP).toMatchObject({
      available: false,
      reason: 'El retiro no está disponible en esta tienda.',
    });
    expect(op.modes.DELIVERY).toMatchObject({
      available: false,
      opensAt: 'hoy a las 19:00',
      reason: 'El delivery no está disponible ahora. Abre hoy a las 19:00.',
    });
  });

  it('capacidad: solo bloquea si hay un máximo y se alcanzó', () => {
    expect(capacityAvailable(null, 50)).toBe(true);
    expect(capacityAvailable(3, 2)).toBe(true);
    expect(capacityAvailable(3, 3)).toBe(false);
    expect(
      storeOperation(store({ maxConcurrentOrders: 2 }), lunesMediodia, 2)
        .blockers[0].code,
    ).toBe('CAPACITY_FULL');
    // C3.2 no crea pedidos: con 0 activos nunca se llena.
    expect(
      storeOperation(store({ maxConcurrentOrders: 1 }), lunesMediodia)
        .accepting,
    ).toBe(true);
  });
});

describe('mínimo, envío y envío gratis (Decimal exacto)', () => {
  const zone = {
    fee: D('80.00'),
    minOrderAmount: D('400.00'),
    freeShippingFrom: D('1500.00'),
  };

  it('aplica la tarifa del barrio y avisa cuánto falta para el envío gratis', () => {
    const t = fulfillmentTerms(D('1000.10'), null, zone);
    expect(t.deliveryFee.toFixed(2)).toBe('80.00');
    expect(t.freeShippingApplied).toBe(false);
    expect(t.missingForFreeShipping!.toFixed(2)).toBe('499.90');
    expect(t.meetsMinimum).toBe(true);
  });

  it('envío gratis al alcanzar el monto', () => {
    const t = fulfillmentTerms(D('1500.00'), null, zone);
    expect(t.deliveryFee.toFixed(2)).toBe('0.00');
    expect(t.freeShippingApplied).toBe(true);
    expect(t.missingForFreeShipping).toBeNull();
  });

  it('rige el mínimo más alto entre tienda y barrio', () => {
    const t = fulfillmentTerms(D('450.00'), D('500.00'), zone);
    expect(t.minimum!.toFixed(2)).toBe('500.00');
    expect(t.meetsMinimum).toBe(false);
    expect(t.missingForMinimum!.toFixed(2)).toBe('50.00');
    // Retiro: solo el mínimo de la tienda, sin envío.
    const pickup = fulfillmentTerms(D('450.00'), null, null);
    expect(pickup.meetsMinimum).toBe(true);
    expect(pickup.deliveryFee.toFixed(2)).toBe('0.00');
  });

  it('sin errores de coma flotante (0.1 + 0.2)', () => {
    const t = fulfillmentTerms(D('0.1').plus(D('0.2')), D('0.30'), null);
    expect(t.meetsMinimum).toBe(true);
  });
});

describe('datos del comprador', () => {
  it('normaliza celulares uruguayos y rechaza números imposibles', () => {
    expect(normalizeBuyerPhone('099 123 456')).toBe('+59899123456');
    expect(normalizeBuyerPhone('+598 99 123 456')).toBe('+59899123456');
    expect(normalizeBuyerPhone('2901 2345')).toBe('+59829012345');
    expect(normalizeBuyerPhone('+54 9 11 5555 1234')).toBe('+5491155551234');
    expect(normalizeBuyerPhone('099 123')).toBeNull();
    expect(normalizeBuyerPhone('099-ABC-456')).toBeNull();
  });

  it('pide nombre y contacto; el email es opcional', () => {
    expect(
      validateBuyer({
        name: ' Ana  Pérez ',
        phone: '099123456',
        orderedFor: 'SELF',
      }),
    ).toEqual({
      ok: true,
      value: {
        name: 'Ana Pérez',
        phoneE164: '+59899123456',
        email: null,
        orderedFor: 'SELF',
        purchaserPhoneE164: '+59899123456',
      },
    });
    const bad = validateBuyer({ name: 'A', phone: '', email: 'ana@' });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.errors.map((e) => e.field)).toEqual([
      'name',
      'phone',
      'email',
      'orderedFor',
    ]);
  });
});

describe('C5.4 — quién compra', () => {
  it('"para mí": el celular de contacto es el del comprador', () => {
    const r = validateBuyer({
      name: 'Ana',
      phone: '099123456',
      orderedFor: 'SELF',
    });
    expect(r.ok && r.value).toMatchObject({
      orderedFor: 'SELF',
      purchaserPhoneE164: '+59899123456',
    });
  });

  it('D1: sin elegir (o con un valor inventado) nunca se asume "para mí"', () => {
    for (const orderedFor of [undefined, null, '', 'self', 'otra-cosa']) {
      const r = validateBuyer({ name: 'Ana', phone: '099123456', orderedFor });
      expect(!r.ok && r.errors.map((e) => e.field)).toEqual(['orderedFor']);
    }
  });

  it('"para otra persona": el contacto NO es el comprador; su celular propio es opcional', () => {
    const gift = validateBuyer({
      name: 'Bruno (recibe)',
      phone: '099111222',
      orderedFor: 'OTHER',
    });
    expect(gift.ok && gift.value).toMatchObject({
      phoneE164: '+59899111222',
      orderedFor: 'OTHER',
      purchaserPhoneE164: null,
    });
    const own = validateBuyer({
      name: 'Bruno (recibe)',
      phone: '099111222',
      orderedFor: 'OTHER',
      purchaserPhone: '098 765 432',
    });
    expect(own.ok && own.value.purchaserPhoneE164).toBe('+59898765432');
    const bad = validateBuyer({
      name: 'Bruno',
      phone: '099111222',
      orderedFor: 'OTHER',
      purchaserPhone: '12',
    });
    expect(!bad.ok && bad.errors.map((e) => e.field)).toEqual([
      'purchaserPhone',
    ]);
  });

  it('con SELF no se aceptan restos de la otra modalidad (celular propio aparte)', () => {
    const r = validateBuyer({
      name: 'Ana',
      phone: '099123456',
      orderedFor: 'SELF',
      purchaserPhone: '098000000',
    });
    expect(!r.ok && r.errors.map((e) => e.field)).toEqual(['purchaserPhone']);
  });
});

describe('derecho de arrepentimiento', () => {
  it('antes del 1/1/2027: 5 días hábiles, con aviso del cambio', () => {
    const r = withdrawalRight(at('2026-12-31T23:59:00'));
    expect(r).toMatchObject({
      regime: 'LEY_17250_ART16',
      days: 5,
      dayKind: 'HABILES',
      buttonRequired: false,
    });
    expect(r.upcoming).toContain('10 días corridos');
  });

  it('desde el 1/1/2027 (hora de Uruguay): 10 días corridos y botón', () => {
    // 00:30 del 1/1 en Montevideo (03:30 UTC): ya rige la reforma.
    const r = withdrawalRight(at('2027-01-01T00:30:00'));
    expect(r).toMatchObject({
      regime: 'LEY_20531_ART108',
      days: 10,
      dayKind: 'CORRIDOS',
      buttonRequired: true,
      upcoming: null,
    });
    expect(r.exceptions.length).toBeGreaterThan(0);
    // Las excepciones informan; nunca son un rechazo automático.
    expect(r.exceptionsNote).toContain('igual podés enviar tu solicitud');
    expect(r.sources[0].url).toContain('impo.com.uy');
  });
});
