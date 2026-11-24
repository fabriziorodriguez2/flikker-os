/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument --
   Test de integración: lee cuerpos HTTP sin tipar (supertest). */
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import {
  CommerceStatus,
  CommerceZoneKind,
  ExperienceVersion,
  MembershipRole,
  Prisma,
} from '@prisma/client';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../../../prisma/prisma.service';
import { PrismaModule } from '../../../prisma/prisma.module';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { HttpExceptionFilter } from '../../../common/filters/http-exception.filter';
import {
  createTestBusiness,
  createTestMembership,
  createTestUser,
  makeTestSuffix,
} from '../../reviews/reviews.test-helpers';
import { neighborhoodAt } from '../geo/neighborhoods';
import { GEOCODER, type GeocoderProvider } from '../geo/geocoder';
import { LocalObjectStorage } from '../storage/local-object-storage';
import { OBJECT_STORAGE } from '../storage/object-storage';
import { StorefrontModule } from './storefront.module';
import { CommerceSetupController } from '../commerce-setup.controller';
import { CommerceModule } from '../commerce.module';

class FakeJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const userId = req.headers['x-test-user-id'];
    if (!userId) return false;
    req.user = {
      id: userId,
      email: 'c@test.local',
      firstName: 'C',
      lastName: 'T',
      isActive: true,
      isPlatformAdmin: false,
    };
    return true;
  }
}

/** Geocodificador falso: nunca se llama a un proveedor real. */
const fakeGeocoder: GeocoderProvider & { calls: string[] } = {
  name: 'geoapify',
  calls: [],
  search(query: string) {
    fakeGeocoder.calls.push(query);
    if (query.startsWith('Benito Blanco')) {
      return Promise.resolve([
        {
          label: 'Benito Blanco 1000, Pocitos, Montevideo',
          ...POCITOS,
          addressLine: 'Benito Blanco 1000',
          city: 'Montevideo',
          region: 'Montevideo',
          country: 'UY',
          confidence: 1,
          precision: 'EXACT' as const,
          resultType: 'building',
          suburb: 'Pocitos',
          kind: 'ADDRESS' as const,
        },
      ]);
    }
    if (query.startsWith('Rambla')) {
      // El proveedor dice "Pocitos", pero el punto cae en otro barrio oficial.
      return Promise.resolve([
        {
          label: 'Rambla, Pocitos',
          ...CARRASCO,
          addressLine: 'Rambla',
          city: 'Montevideo',
          region: 'Montevideo',
          country: 'UY',
          confidence: 1,
          precision: 'EXACT' as const,
          resultType: 'building',
          suburb: 'Pocitos',
          kind: 'ADDRESS' as const,
        },
      ]);
    }
    if (query.startsWith('Pocitos')) {
      return Promise.resolve([
        {
          label: 'Pocitos, Montevideo',
          ...POCITOS,
          addressLine: null,
          city: 'Montevideo',
          region: 'Montevideo',
          country: 'UY',
          confidence: 0.5,
          precision: 'APPROXIMATE' as const,
          resultType: 'suburb',
          suburb: 'Pocitos',
          kind: 'ADDRESS' as const,
        },
      ]);
    }
    return Promise.resolve([]);
  },
};

// Puntos reales del catálogo oficial de barrios (se verifican abajo).
const POCITOS = { lat: -34.9105, lng: -56.1505 };
const CARRASCO = { lat: -34.8873, lng: -56.0565 };
const COLONIA = { lat: -34.4626, lng: -57.8398 };

type Body = Record<string, any>;

function localToday(tz = 'America/Montevideo') {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

const ALWAYS_OPEN = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [
    d,
    [{ open: '00:00', close: '24:00' }],
  ]),
);

describe('Flikker Commerce — checkout (C3.2, integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let dir: string;
  const s = makeTestSuffix();
  const sub = (label: string) =>
    `k${s
      .replace(/[^a-z0-9]/gi, '')
      .toLowerCase()
      .slice(-10)}${label}`.slice(0, 30);
  const users: string[] = [];
  const businesses: string[] = [];
  const http = () => request(app.getHttpServer());
  const C = '/commerce/catalog';
  const P = '/commerce/storefront/preview';
  type Ctx = {
    biz: string;
    owner: string;
    storeId: string;
    subdomain: string;
    h: Record<string, string>;
  };

  async function store(label: string): Promise<Ctx> {
    const b = await createTestBusiness(prisma, `${s}-${label}`);
    await prisma.business.update({
      where: { id: b.id },
      data: {
        experienceVersion: ExperienceVersion.CHECKIN_V2,
        legalName: `Razón Social ${label} SRL`,
      },
    });
    businesses.push(b.id);
    const u = await createTestUser(prisma, `${s}-${label}-o`);
    users.push(u.id);
    await createTestMembership(prisma, u.id, b.id, MembershipRole.OWNER);
    const h = { 'x-test-user-id': u.id, 'x-business-id': b.id };
    await http().post('/commerce/enable').set(h).expect(200);
    const subdomain = sub(label);
    const row = await prisma.commerceStore.update({
      where: { businessId: b.id },
      data: {
        subdomain,
        publicName: `Tienda ${label}`,
        pickupEnabled: true,
        deliveryEnabled: true,
        deliveryCityId: 'uy-montevideo',
        phone: '+59829001234',
        email: 'hola@tienda.test',
        addressLine: 'Avenida Brasil 2500',
        city: 'Montevideo',
        timezone: 'America/Montevideo',
        currency: 'UYU',
        prepTimeMinutes: 20,
        orderHours: ALWAYS_OPEN,
        paymentMethods: {
          pickup: ['CASH_ON_PICKUP'],
          delivery: ['CASH_ON_DELIVERY', 'MERCADO_PAGO'],
        },
      },
    });
    await prisma.commerceDeliveryZone.create({
      data: {
        businessId: b.id,
        storeId: row.id,
        name: 'Pocitos',
        kind: CommerceZoneKind.NEIGHBORHOOD,
        cityId: 'uy-montevideo',
        neighborhoodId: neighborhoodAt('uy-montevideo', POCITOS)!.id,
        color: '#1F6F5C',
        fee: '80.00',
        minOrderAmount: '400.00',
        freeShippingFrom: '1500.00',
        etaMinMinutes: 30,
        etaMaxMinutes: 45,
      },
    });
    return { biz: b.id, owner: u.id, storeId: row.id, subdomain, h };
  }

  const product = async (ctx: Ctx, body: Body = {}) =>
    (
      await http()
        .post(`${C}/products`)
        .set(ctx.h)
        .send({ name: 'Café', price: '120', status: 'ACTIVE', ...body })
        .expect(201)
    ).body as Body;

  const BUYER = { name: 'Ana Pérez', phone: '099 123 456', orderedFor: 'SELF' };
  const quote = (ctx: Ctx, body: Body) =>
    http().post(`${P}/checkout/quote`).set(ctx.h).send(body);
  const codes = (b: Body) => (b.blockers as Body[]).map((x) => x.code);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'flk-checkout-'));
    const moduleRef = await Test.createTestingModule({
      imports: [
        PrismaModule,
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 10_000 }]),
        CommerceModule,
        StorefrontModule,
      ],
    })
      .overrideGuard(JwtGuard)
      .useClass(FakeJwtGuard)
      .overrideProvider(GEOCODER)
      .useValue(fakeGeocoder)
      .overrideProvider(OBJECT_STORAGE)
      .useValue(
        new LocalObjectStorage(
          dir,
          'secreto-test',
          'http://api.test',
          'commerce-private',
          'commerce-public',
        ),
      )
      .compile();
    expect(moduleRef.get(CommerceSetupController)).toBeDefined();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
    await prisma.commerceProduct.deleteMany({ where });
    await prisma.commerceCategory.deleteMany({ where });
    await prisma.commerceDeliveryZone.deleteMany({ where });
    await prisma.commerceStore.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.membership.deleteMany({ where });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('los puntos de prueba caen en los barrios oficiales esperados', () => {
    expect(neighborhoodAt('uy-montevideo', POCITOS)?.name).toBe('Pocitos');
    expect(neighborhoodAt('uy-montevideo', CARRASCO)?.name).toBe('Carrasco');
    expect(neighborhoodAt('uy-montevideo', COLONIA)).toBeNull();
  });

  it('invitado con retiro: datos, modalidad, pago y resumen, sin crear nada', async () => {
    const ctx = await store('pickup');
    const latte = await product(ctx, { name: 'Latte', price: '150.50' });
    const before = await prisma.commerceStore.findUniqueOrThrow({
      where: { id: ctx.storeId },
    });
    const consentsBefore = await prisma.customerConsentEvent.count({
      where: { businessId: ctx.biz },
    });

    const res = await quote(ctx, {
      lines: [{ key: '0', productId: latte.id, quantity: 3 }],
      buyer: BUYER,
      fulfillment: 'PICKUP',
      paymentMethod: 'CASH_ON_PICKUP',
      consent: { whatsapp: true, email: false },
    }).expect(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const q = res.body as Body;
    expect(q.blockers).toEqual([]);
    expect(q).toMatchObject({
      demo: true,
      ready: true,
      // C3.3: en la vista previa se confirma un pedido de PRUEBA (esta
      // cotización no escribe nada; confirmar es otro endpoint).
      canPlaceOrder: true,
      placeOrderLabel: 'Confirmar pedido de prueba',
      totals: { subtotal: '451.50', deliveryFee: '0.00', total: '451.50' },
      payment: { selected: 'CASH_ON_PICKUP' },
      store: {
        name: 'Tienda pickup',
        legalName: 'Razón Social pickup SRL',
        phone: '+59829001234',
      },
      consent: { whatsappGranted: true, emailGranted: false },
    });
    expect(q.cart.lines[0]).toMatchObject({ status: 'OK', total: '451.50' });
    expect(q.legal.withdrawal.sources[0].url).toContain('impo.com.uy');
    // La respuesta no devuelve los datos personales.
    expect(JSON.stringify(q)).not.toContain('Ana Pérez');
    expect(JSON.stringify(q)).not.toContain('099 123 456');

    // Nada se escribió: ni la tienda, ni consentimientos, ni pedidos.
    const after = await prisma.commerceStore.findUniqueOrThrow({
      where: { id: ctx.storeId },
    });
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(
      await prisma.customerConsentEvent.count({
        where: { businessId: ctx.biz },
      }),
    ).toBe(consentsBefore);
    expect(
      await prisma.customer.count({ where: { businessId: ctx.biz } }),
    ).toBe(0);
    // Cotizar nunca crea pedidos, reservas ni pagos (confirmar es otro endpoint).
    const where = { businessId: ctx.biz };
    expect([
      await prisma.commerceOrder.count({ where }),
      await prisma.commerceStockReservation.count({ where }),
      await prisma.commercePayment.count({ where }),
    ]).toEqual([0, 0, 0]);
  });

  it('delivery: barrio desde las coordenadas, tarifa, mínimo, envío gratis y fuera de cobertura', async () => {
    const ctx = await store('deliv');
    const burger = await product(ctx, { name: 'Hamburguesa', price: '350.50' });
    const base = {
      buyer: BUYER,
      fulfillment: 'DELIVERY',
      paymentMethod: 'CASH_ON_DELIVERY',
    };
    const at = (point: { lat: number; lng: number }, confirmed = true) => ({
      ...point,
      confirmed,
      addressText: 'Benito Blanco 1000',
      apartment: 'Apto 302',
    });

    // 1 hamburguesa: debajo del mínimo del barrio (400).
    const low = (
      await quote(ctx, {
        ...base,
        lines: [{ productId: burger.id, quantity: 1 }],
        delivery: at(POCITOS),
      }).expect(200)
    ).body as Body;
    expect(codes(low)).toEqual(['BELOW_MINIMUM']);
    expect(low.minimum).toEqual({
      amount: '400.00',
      met: false,
      missing: '49.50',
    });

    // 2: cubre el mínimo, paga envío y le faltan 799 para el envío gratis.
    const two = (
      await quote(ctx, {
        ...base,
        lines: [{ productId: burger.id, quantity: 2 }],
        delivery: at(POCITOS),
      }).expect(200)
    ).body as Body;
    expect(two.blockers).toEqual([]);
    expect(two.delivery).toMatchObject({
      status: 'COVERED',
      neighborhood: { name: 'Pocitos' },
      fee: '80.00',
      missingForFreeShipping: '799.00',
      address: { apartment: 'Apto 302' },
    });
    expect(two.totals).toEqual({
      subtotal: '701.00',
      deliveryFee: '80.00',
      total: '781.00',
    });

    // 5: envío gratis.
    const five = (
      await quote(ctx, {
        ...base,
        lines: [{ productId: burger.id, quantity: 5 }],
        delivery: at(POCITOS),
      }).expect(200)
    ).body as Body;
    expect(five.delivery).toMatchObject({
      fee: '0.00',
      freeShippingApplied: true,
    });
    expect(five.totals.total).toBe('1752.50');

    // Carrasco: el comercio no reparte ahí.
    const far = (
      await quote(ctx, {
        ...base,
        lines: [{ productId: burger.id, quantity: 2 }],
        delivery: at(CARRASCO),
      }).expect(200)
    ).body as Body;
    expect(far.blockers[0]).toMatchObject({
      code: 'NOT_COVERED',
      message: 'No hacemos envíos a Carrasco.',
      step: 'address',
    });
    expect(far.totals.deliveryFee).toBe('0.00');
    expect(far.ready).toBe(false);

    // Fuera de la ciudad.
    expect(
      codes(
        (
          await quote(ctx, {
            ...base,
            lines: [{ productId: burger.id, quantity: 2 }],
            delivery: at(COLONIA),
          }).expect(200)
        ).body,
      ),
    ).toEqual(['OUTSIDE_AREA']);

    // Sin confirmar el pin: no se cotiza el envío aunque el punto esté cubierto.
    const unconfirmed = (
      await quote(ctx, {
        ...base,
        lines: [{ productId: burger.id, quantity: 2 }],
        delivery: at(POCITOS, false),
      }).expect(200)
    ).body as Body;
    expect(codes(unconfirmed)).toEqual(['ADDRESS_NEEDS_CONFIRMATION']);
    expect(unconfirmed.delivery.fee).toBeNull();
  });

  it('el navegador no puede mandar precios, tarifas, barrio ni fecha programada', async () => {
    const ctx = await store('tamper');
    const p = await product(ctx);
    const line = { productId: p.id, quantity: 1 };
    for (const extra of [
      { subtotal: '1.00' },
      { total: '1.00' },
      { deliveryFee: '0' },
      { discount: '100' },
      { requestedFor: '2026-12-01T10:00:00Z' },
      {
        delivery: {
          ...POCITOS,
          confirmed: true,
          addressText: 'x y z',
          neighborhood: 'Carrasco',
        },
      },
      {
        delivery: {
          ...POCITOS,
          confirmed: true,
          addressText: 'x y z',
          fee: '0',
        },
      },
      { lines: [{ ...line, unitPrice: '1' }] },
    ]) {
      await quote(ctx, { lines: [line], ...extra }).expect(400);
    }
    await quote(ctx, { lines: [line], fulfillment: 'TELEPORT' }).expect(400);
    await quote(ctx, { lines: [line], paymentMethod: 'BITCOIN' }).expect(400);
  });

  it('medios de pago por modalidad: configuración del panel y lo que ve el comprador', async () => {
    const ctx = await store('pay');
    const p = await product(ctx, { price: '500' });
    const lines = [{ productId: p.id, quantity: 1 }];

    // El efectivo de una modalidad no se puede ofrecer en la otra.
    const bad = await http()
      .patch('/commerce/payment-methods')
      .set(ctx.h)
      .send({ pickup: ['CASH_ON_DELIVERY'], delivery: [] })
      .expect(400);
    expect(bad.body.message).toContain('solo se puede ofrecer para delivery');

    await http()
      .patch('/commerce/payment-methods')
      .set(ctx.h)
      .send({ pickup: ['CASH_ON_PICKUP'], delivery: ['MERCADO_PAGO'] })
      .expect(200);
    const audit = await prisma.auditLog.findFirst({
      where: {
        businessId: ctx.biz,
        action: 'COMMERCE_PAYMENT_METHODS_UPDATED',
      },
    });
    expect(audit).not.toBeNull();
    const view = await http().get('/commerce').set(ctx.h).expect(200);
    expect(view.body.store.paymentMethods).toEqual({
      pickup: ['CASH_ON_PICKUP'],
      delivery: ['MERCADO_PAGO'],
    });

    // Retiro: efectivo al retirar, y nada de "al recibir".
    const pickup = (
      await quote(ctx, {
        lines,
        buyer: BUYER,
        fulfillment: 'PICKUP',
      }).expect(200)
    ).body as Body;
    expect(pickup.payment.options.map((o: Body) => o.code)).toEqual([
      'CASH_ON_PICKUP',
    ]);
    expect(codes(pickup)).toEqual(['PAYMENT_METHOD_REQUIRED']);

    // Delivery con solo Mercado Pago (C4): se ve como próximamente y no deja seguir.
    const delivery = (
      await quote(ctx, {
        lines,
        buyer: BUYER,
        fulfillment: 'DELIVERY',
        paymentMethod: 'MERCADO_PAGO',
        delivery: {
          ...POCITOS,
          confirmed: true,
          addressText: 'Benito Blanco 1000',
        },
      }).expect(200)
    ).body as Body;
    expect(delivery.payment.options).toEqual([
      expect.objectContaining({ code: 'MERCADO_PAGO', selectable: false }),
    ]);
    expect(codes(delivery)).toEqual(['NO_PAYMENT_METHOD']);
  });

  it('horarios, cierres excepcionales y pausa de pedidos (sin tocar nada más)', async () => {
    const ctx = await store('hours');
    const p = await product(ctx, { price: '500' });
    const ready = {
      lines: [{ productId: p.id, quantity: 1 }],
      buyer: BUYER,
      fulfillment: 'PICKUP',
      paymentMethod: 'CASH_ON_PICKUP',
    };
    expect((await quote(ctx, ready).expect(200)).body.ready).toBe(true);

    // Hoy cerrado.
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { closedDates: [localToday()] },
    });
    expect(codes((await quote(ctx, ready).expect(200)).body)).toEqual([
      'CLOSED_TODAY',
      'MODE_CLOSED',
    ]);
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { closedDates: [] },
    });

    // Retiro con horario propio vacío para hoy: usa su horario, no el general.
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { pickupHours: { mon: [{ open: '03:00', close: '03:01' }] } },
    });
    const pickupClosed = (await quote(ctx, ready).expect(200)).body as Body;
    expect(pickupClosed.operation.modes.PICKUP.available).toBe(false);
    expect(codes(pickupClosed)).toContain('MODE_CLOSED');
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { pickupHours: Prisma.DbNull },
    });

    // Pausar pedidos por 30 minutos desde el panel.
    const paused = await http()
      .patch('/commerce/orders-pause')
      .set(ctx.h)
      .send({ paused: true, minutes: 30, reason: 'Cocina saturada.' })
      .expect(200);
    expect(paused.body.paused).toBe(true);
    const q = (await quote(ctx, ready).expect(200)).body as Body;
    expect(q.blockers[0]).toMatchObject({ code: 'ORDERS_PAUSED' });
    expect(q.blockers[0].message).toContain('Cocina saturada.');
    const view = await http().get('/commerce').set(ctx.h).expect(200);
    expect(view.body.store.ordersPause).toMatchObject({
      paused: true,
      reason: 'Cocina saturada.',
    });
    // Pausar no cambia el estado de la tienda (ni la despublica).
    expect(
      (
        await prisma.commerceStore.findUniqueOrThrow({
          where: { id: ctx.storeId },
        })
      ).status,
    ).toBe(CommerceStatus.SETUP_IN_PROGRESS);

    await http()
      .patch('/commerce/orders-pause')
      .set(ctx.h)
      .send({ paused: false })
      .expect(200);
    expect((await quote(ctx, ready).expect(200)).body.ready).toBe(true);
    expect(
      await prisma.auditLog.count({
        where: {
          businessId: ctx.biz,
          action: { in: ['COMMERCE_ORDERS_PAUSED', 'COMMERCE_ORDERS_RESUMED'] },
        },
      }),
    ).toBe(2);

    // Tienda pausada (estado del módulo).
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { status: CommerceStatus.PAUSED },
    });
    expect(codes((await quote(ctx, ready).expect(200)).body)).toEqual([
      'STORE_PAUSED',
    ]);
  });

  it('precios que cambiaron y productos agotados se recalculan en el backend', async () => {
    const ctx = await store('stock');
    const a = await product(ctx, { name: 'Medialuna', price: '55' });
    const b = await product(ctx, { name: 'Alfajor', price: '90' });
    const body = {
      lines: [
        { key: '0', productId: a.id, quantity: 4 },
        { key: '1', productId: b.id, quantity: 1 },
      ],
      buyer: BUYER,
      fulfillment: 'PICKUP',
      paymentMethod: 'CASH_ON_PICKUP',
    };
    const first = (await quote(ctx, body).expect(200)).body as Body;
    expect(first.totals.total).toBe('310.00');

    await prisma.commerceProduct.update({
      where: { id: a.id },
      data: { price: '62.00' },
    });
    const pricier = (await quote(ctx, body).expect(200)).body as Body;
    expect(pricier.cart.lines[0].unitPrice).toBe('62.00');
    expect(pricier.totals.total).toBe('338.00');
    expect(pricier.quoteHash).not.toBe(first.quoteHash);

    await prisma.commerceProduct.update({
      where: { id: b.id },
      data: { soldOutUntil: new Date(Date.now() + 3_600_000) },
    });
    const soldOut = (await quote(ctx, body).expect(200)).body as Body;
    expect(soldOut.cart.lines[1].status).toBe('UNAVAILABLE');
    expect(codes(soldOut)).toEqual(['CART_INVALID']);
    expect(soldOut.ready).toBe(false);
  });

  it('aislamiento entre tiendas: productos ajenos y vista previa ajena', async () => {
    const mine = await store('isoa');
    const other = await store('isob');
    const foreign = await product(other, { name: 'Ajeno', price: '10' });
    const q = (
      await quote(mine, {
        lines: [{ productId: foreign.id, quantity: 1 }],
        buyer: BUYER,
        fulfillment: 'PICKUP',
        paymentMethod: 'CASH_ON_PICKUP',
      }).expect(200)
    ).body as Body;
    expect(q.cart.lines[0]).toMatchObject({ status: 'REMOVED', name: null });
    expect(codes(q)).toEqual(['CART_INVALID']);
    expect(q.totals.total).toBe('0.00');
    // El dueño de una tienda no puede cotizar en la vista previa de otra.
    await http()
      .post(`${P}/checkout/quote`)
      .set({ 'x-test-user-id': mine.owner, 'x-business-id': other.biz })
      .send({ lines: [] })
      .expect(403);
    // Sin sesión, tampoco.
    await http().post(`${P}/checkout/quote`).send({ lines: [] }).expect(403);
  });

  it('la tienda pública todavía no tiene checkout (ni publicada)', async () => {
    const ctx = await store('public');
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { status: CommerceStatus.ACTIVE },
    });
    const p = await product(ctx);
    await http()
      .post(`/public/stores/${ctx.subdomain}/checkout/quote`)
      .send({ lines: [{ productId: p.id, quantity: 1 }] })
      .expect(404);
    await http()
      .post(`/public/stores/${ctx.subdomain}/checkout/address`)
      .send({ q: 'Benito Blanco 1000' })
      .expect(404);
    for (const path of ['checkout/place', 'orders', 'payments']) {
      await http()
        .post(`/public/stores/${ctx.subdomain}/${path}`)
        .send({})
        .expect(404);
    }
  });

  it('dirección: barrio oficial desde el punto, y confirmar si es aproximada o dudosa', async () => {
    const ctx = await store('addr');
    const find = async (q: string) =>
      (
        await http()
          .post(`${P}/checkout/address`)
          .set(ctx.h)
          .send({ q })
          .expect(200)
      ).body as Body;

    const exact = await find('Benito Blanco 1000');
    expect(exact.status).toBe('FOUND');
    expect(exact.results[0]).toMatchObject({
      precision: 'EXACT',
      neighborhood: { name: 'Pocitos' },
      needsConfirmation: false,
    });
    // El proveedor dice "Pocitos" pero el punto está en Carrasco: se confirma.
    const mismatch = await find('Rambla 123');
    expect(mismatch.results[0]).toMatchObject({
      neighborhood: { name: 'Carrasco' },
      needsConfirmation: true,
    });
    // Solo el barrio: aproximado, hay que marcar el punto.
    const approx = await find('Pocitos');
    expect(approx.results[0]).toMatchObject({
      precision: 'APPROXIMATE',
      needsConfirmation: true,
    });
    expect((await find('Calle inexistente 9999')).status).toBe('NOT_FOUND');
    await http()
      .post(`${P}/checkout/address`)
      .set(ctx.h)
      .send({ q: 'ab' })
      .expect(400);
  });
});
