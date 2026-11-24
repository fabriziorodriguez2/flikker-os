/* eslint-disable @typescript-eslint/no-unsafe-return --
   Las respuestas HTTP de supertest son `any`; se validan con expect(). */
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import {
  CommerceZoneKind,
  ExperienceVersion,
  MembershipRole,
  Prisma,
} from '@prisma/client';
import { randomBytes } from 'crypto';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { App } from 'supertest/types';
import { HttpExceptionFilter } from '../../../common/filters/http-exception.filter';
import { PrismaModule } from '../../../prisma/prisma.module';
import { PrismaService } from '../../../prisma/prisma.service';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import {
  createTestBusiness,
  createTestMembership,
  createTestUser,
  makeTestSuffix,
} from '../../reviews/reviews.test-helpers';
import { CommerceModule } from '../commerce.module';
import { GEOCODER, type GeocoderProvider } from '../geo/geocoder';
import { neighborhoodAt } from '../geo/neighborhoods';
import { LocalObjectStorage } from '../storage/local-object-storage';
import { OBJECT_STORAGE } from '../storage/object-storage';
import { StorefrontCheckoutService } from '../storefront/checkout.service';
import { StorefrontModule } from '../storefront/storefront.module';
import {
  BUSINESS_FIELDS,
  type StoreWithBusiness,
} from '../storefront/storefront.service';
import { OrderLifecycleService } from './order-lifecycle.service';
import { OrderPaymentsService } from './order-payments.service';
import {
  OrderPlacementService,
  type PlaceOrderResult,
} from './order-placement.service';
import type { PlaceOrderDto } from './orders.dto';
import { OrdersModule } from './orders.module';
import { OrdersService } from './orders.service';
import {
  ONLINE_PAYMENT_PROVIDER,
  onlinePaymentProviderFromEnv,
  SimulatedPaymentProvider,
} from './payment-provider';

/**
 * C3.3 — Motor de pedidos contra Postgres real (base local de tests).
 *
 * Real y no con mocks porque lo que importa vive en la base: el índice único
 * de idempotencia, el bloqueo de la fila de la tienda, las escrituras
 * condicionales de stock y de estado, y la atomicidad de la transacción.
 * Las pruebas de concurrencia disparan muchas solicitudes a la vez y miran
 * el resultado en la base, no en memoria.
 */
jest.setTimeout(120_000);

class FakeJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const userId = req.headers['x-test-user-id'];
    if (!userId) return false;
    req.user = {
      id: userId,
      email: 'o@test.local',
      firstName: 'Ana',
      lastName: 'Dueña',
      isActive: true,
      isPlatformAdmin: false,
    };
    return true;
  }
}

const noGeocoder: GeocoderProvider = {
  name: 'geoapify',
  search: () => Promise.resolve([]),
};

const POCITOS = { lat: -34.9105, lng: -56.1505 };
const CARRASCO = { lat: -34.8873, lng: -56.0565 };
const ALWAYS_OPEN = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [
    d,
    [{ open: '00:00', close: '24:00' }],
  ]),
);
const BUYER = { name: 'Ana Pérez', phone: '099 123 456', orderedFor: 'SELF' };
const DELIVERY = {
  ...POCITOS,
  confirmed: true,
  addressText: 'Benito Blanco 1000',
  apartment: 'Apto 3',
};
type Body = Record<string, any>;
const key = () => randomBytes(16).toString('hex');
/** Comprador distinto por índice (celulares uruguayos válidos). */
const buyerN = (i: number) => ({
  name: `Comprador ${i}`,
  orderedFor: 'SELF',
  phone: `0${91000000 + i}`,
});

describe('Flikker Commerce — motor de pedidos (C3.3, integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let placement: OrderPlacementService;
  let checkout: StorefrontCheckoutService;
  let lifecycle: OrderLifecycleService;
  let payments: OrderPaymentsService;
  let orders: OrdersService;
  let dir: string;
  const s = makeTestSuffix();
  const users: string[] = [];
  const businesses: string[] = [];
  const http = () => request(app.getHttpServer());
  const P = '/commerce/storefront/preview';
  const O = '/commerce/orders';

  interface Ctx {
    biz: string;
    owner: string;
    storeId: string;
    h: Record<string, string>;
    zoneId: string;
  }

  async function member(ctx: Ctx, role: MembershipRole, label: string) {
    const u = await createTestUser(
      prisma,
      `${s}-${label}-${randomBytes(3).toString('hex')}`,
    );
    users.push(u.id);
    await createTestMembership(prisma, u.id, ctx.biz, role);
    return {
      id: u.id,
      h: { 'x-test-user-id': u.id, 'x-business-id': ctx.biz },
    };
  }

  async function store(
    label: string,
    extra: Prisma.CommerceStoreUpdateInput = {},
  ): Promise<Ctx> {
    const b = await createTestBusiness(prisma, `${s}-${label}`);
    await prisma.business.update({
      where: { id: b.id },
      data: {
        experienceVersion: ExperienceVersion.CHECKIN_V2,
        legalName: `${label} SRL`,
      },
    });
    businesses.push(b.id);
    const u = await createTestUser(prisma, `${s}-${label}-o`);
    users.push(u.id);
    await createTestMembership(prisma, u.id, b.id, MembershipRole.OWNER);
    const h = { 'x-test-user-id': u.id, 'x-business-id': b.id };
    await http().post('/commerce/enable').set(h).expect(200);
    const row = await prisma.commerceStore.update({
      where: { businessId: b.id },
      data: {
        publicName: `Tienda ${label}`,
        pickupEnabled: true,
        deliveryEnabled: true,
        deliveryCityId: 'uy-montevideo',
        phone: '+59829001234',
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
        // Activa: los tests de pedidos reales usan el canal público del motor.
        status: 'ACTIVE',
        ...extra,
      },
    });
    const zone = await prisma.commerceDeliveryZone.create({
      data: {
        businessId: b.id,
        storeId: row.id,
        name: 'Pocitos',
        kind: CommerceZoneKind.NEIGHBORHOOD,
        cityId: 'uy-montevideo',
        neighborhoodId: neighborhoodAt('uy-montevideo', POCITOS)!.id,
        color: '#1F6F5C',
        fee: '80.00',
        etaMinMinutes: 30,
        etaMaxMinutes: 45,
      },
    });
    return { biz: b.id, owner: u.id, storeId: row.id, h, zoneId: zone.id };
  }

  let slugN = 0;
  async function product(
    ctx: Ctx,
    data: Partial<Prisma.CommerceProductUncheckedCreateInput> = {},
  ) {
    return prisma.commerceProduct.create({
      data: {
        businessId: ctx.biz,
        storeId: ctx.storeId,
        name: 'Café',
        slug: `p-${++slugN}-${randomBytes(3).toString('hex')}`,
        price: '120.00',
        currency: 'UYU',
        status: 'ACTIVE',
        firstActivatedAt: new Date(),
        ...data,
      },
    });
  }

  async function variantProduct(ctx: Ctx, stock: number) {
    const p = await product(ctx, {
      name: 'Remera',
      price: '500.00',
      hasVariants: true,
    });
    const v = await prisma.commerceProductVariant.create({
      data: {
        businessId: ctx.biz,
        storeId: ctx.storeId,
        productId: p.id,
        name: 'M',
        nameKey: 'm',
        price: '550.00',
        trackStock: true,
        stockQuantity: stock,
      },
    });
    const group = await prisma.commerceModifierGroup.create({
      data: {
        businessId: ctx.biz,
        storeId: ctx.storeId,
        name: 'Estampa',
        nameKey: 'estampa',
        multiple: false,
        minSelect: 0,
        maxSelect: 1,
        options: {
          create: [
            {
              businessId: ctx.biz,
              name: 'Logo',
              nameKey: 'logo',
              priceDelta: '50.00',
            },
            {
              businessId: ctx.biz,
              name: 'Lisa',
              nameKey: 'lisa',
              priceDelta: '0.00',
            },
          ],
        },
      },
      include: { options: { orderBy: { name: 'asc' } } },
    });
    await prisma.commerceProductModifierGroup.create({
      data: { productId: p.id, groupId: group.id, businessId: ctx.biz },
    });
    return { product: p, variant: v, options: group.options };
  }

  async function storeRow(ctx: Ctx): Promise<StoreWithBusiness> {
    return prisma.commerceStore.findUniqueOrThrow({
      where: { id: ctx.storeId },
      include: { business: { select: BUSINESS_FIELDS } },
    });
  }

  function pickupBody(lines: Body[], over: Body = {}): Body {
    return {
      lines: lines.map((l, i) => ({ key: String(i), ...l })),
      buyer: BUYER,
      fulfillment: 'PICKUP',
      paymentMethod: 'CASH_ON_PICKUP',
      ...over,
    };
  }

  /** Cotiza como el navegador y confirma con la huella aceptada. */
  async function accepted(
    ctx: Ctx,
    body: Body,
    mode: 'preview' | 'public' = 'public',
  ) {
    const q = await checkout.quote(
      await storeRow(ctx),
      body as PlaceOrderDto,
      mode,
    );
    return { ...body, acceptedQuoteHash: q.quoteHash } as PlaceOrderDto;
  }

  async function place(
    ctx: Ctx,
    body: Body,
    k = key(),
    mode: 'preview' | 'public' = 'public',
  ) {
    return placement.place(
      await storeRow(ctx),
      await accepted(ctx, body, mode),
      k,
      mode,
    );
  }

  async function settle<T>(promises: Promise<T>[]) {
    const results = await Promise.allSettled(promises);
    return {
      ok: results
        .filter(
          (r): r is PromiseFulfilledResult<Awaited<T>> =>
            r.status === 'fulfilled',
        )
        .map((r) => r.value),
      errors: results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map(
          (r) =>
            (r.reason as { response?: Body }).response ?? {
              message: String(r.reason),
            },
        ),
    };
  }

  const stockOf = async (id: string) =>
    (await prisma.commerceProduct.findUniqueOrThrow({ where: { id } }))
      .stockQuantity;
  const variantStock = async (id: string) =>
    (await prisma.commerceProductVariant.findUniqueOrThrow({ where: { id } }))
      .stockQuantity;
  const act = (ctx: Ctx, id: string, body: Body, h = ctx.h) =>
    http().post(`${O}/${id}/actions`).set(h).send(body);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'flk-orders-'));
    const moduleRef = await Test.createTestingModule({
      imports: [
        PrismaModule,
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100_000 }]),
        CommerceModule,
        StorefrontModule,
        OrdersModule,
      ],
    })
      .overrideGuard(JwtGuard)
      .useClass(FakeJwtGuard)
      .overrideProvider(GEOCODER)
      .useValue(noGeocoder)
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
      // Proveedor online SIMULADO: solo en tests, para probar pagos tardíos y duplicados.
      .overrideProvider(ONLINE_PAYMENT_PROVIDER)
      .useValue(new SimulatedPaymentProvider({ NODE_ENV: 'test' }))
      .compile();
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
    placement = moduleRef.get(OrderPlacementService);
    checkout = moduleRef.get(StorefrontCheckoutService);
    lifecycle = moduleRef.get(OrderLifecycleService);
    payments = moduleRef.get(OrderPaymentsService);
    orders = moduleRef.get(OrdersService);
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
    await prisma.commerceIdempotencyKey.deleteMany({ where });
    await prisma.commerceOrder.deleteMany({ where });
    await prisma.commerceProductModifierGroup.deleteMany({ where });
    await prisma.commerceProduct.deleteMany({ where });
    await prisma.commerceModifierGroup.deleteMany({ where });
    await prisma.commerceDeliveryZone.deleteMany({ where });
    await prisma.commerceStore.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.membership.deleteMany({ where });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // ── Creación ──────────────────────────────────────────────────────────

  it('vista previa: pedido de PRUEBA con snapshot, totales y outbox, sin tocar stock ni numeración real', async () => {
    const ctx = await store('crea');
    const latte = await product(ctx, {
      name: 'Latte',
      price: '150.50',
      trackStock: true,
      stockQuantity: 10,
    });
    const water = await product(ctx, { name: 'Agua', price: '60.00' }); // sin control de stock

    const quoteRes = await http()
      .post(`${P}/checkout/quote`)
      .set(ctx.h)
      .send(
        pickupBody([
          { productId: latte.id, quantity: 2 },
          { productId: water.id, quantity: 3 },
        ]),
      )
      .expect(200);
    expect(quoteRes.body).toMatchObject({
      canPlaceOrder: true,
      placeOrderLabel: 'Confirmar pedido de prueba',
    });
    const k = key();
    const res = await http()
      .post(`${P}/checkout/place`)
      .set({ ...ctx.h, 'idempotency-key': k })
      .send({
        ...pickupBody([
          { productId: latte.id, quantity: 2 },
          { productId: water.id, quantity: 3 },
        ]),
        acceptedQuoteHash: quoteRes.body.quoteHash,
      })
      .expect(201);
    expect(res.body).toMatchObject({
      replayed: false,
      order: {
        number: 1,
        status: 'PENDING_ACCEPTANCE',
        paymentStatus: 'PENDING',
        paymentMethod: 'CASH_ON_PICKUP',
        fulfillment: 'PICKUP',
        total: '481.00', // 2 × 150.50 + 3 × 60 — calculado por el servidor
        currency: 'UYU',
        test: true,
      },
    });

    const order = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: res.body.order.id },
      include: {
        items: { orderBy: { position: 'asc' } },
        reservations: true,
        events: true,
        outbox: true,
      },
    });
    expect(order.buyerPhoneE164).toBe('+59899123456');
    expect(
      order.items.map((i) => [
        i.productName,
        i.quantity,
        i.unitPrice.toFixed(2),
        i.lineTotal.toFixed(2),
      ]),
    ).toEqual([
      ['Latte', 2, '150.50', '301.00'],
      ['Agua', 3, '60.00', '180.00'],
    ]);
    // C3.4: un pedido de prueba no reserva ni descuenta stock real.
    expect(order.reservations).toHaveLength(0);
    expect(await stockOf(latte.id)).toBe(10);
    expect(await stockOf(water.id)).toBeNull();
    expect(order.trackingTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.order.trackingToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(order.expiresAt!.getTime() - order.placedAt.getTime()).toBe(
      20 * 60_000,
    );
    expect(order.events.map((e) => e.type)).toEqual(['order_created']);
    expect(order.outbox.map((o) => [o.type, o.dedupeKey])).toEqual([
      ['order_created', `${order.id}:order_created`],
    ]);
    // Sin datos personales en el outbox ni en el historial.
    const blob = JSON.stringify([order.outbox, order.events]);
    expect(blob).not.toContain('099 123 456');
    expect(blob).not.toContain('59899123456');
    expect(blob).not.toContain('Ana Pérez');
    expect(order.termsVersion).toBe('commerce-terms-2026-11-v1');
    expect(order.withdrawal).toMatchObject({
      regime: expect.any(String),
      days: expect.any(Number),
    });

    const claim = await prisma.commerceIdempotencyKey.findFirstOrThrow({
      where: { key: k },
    });
    expect(claim).toMatchObject({
      businessId: ctx.biz,
      scope: 'ORDER_PLACE',
      orderId: order.id,
    });
  });

  it('pedido real: reserva solo lo que controla stock; la numeración real no se mezcla con la de prueba', async () => {
    const ctx = await store('real');
    const latte = await product(ctx, {
      name: 'Latte',
      price: '150.50',
      trackStock: true,
      stockQuantity: 10,
    });
    const water = await product(ctx, { name: 'Agua', price: '60.00' });
    const demo = await placement.place(
      await storeRow(ctx),
      await accepted(
        ctx,
        pickupBody([{ productId: latte.id, quantity: 1 }]),
        'preview',
      ),
      key(),
      'preview',
    );
    const real = await place(
      ctx,
      pickupBody([
        { productId: latte.id, quantity: 2 },
        { productId: water.id, quantity: 3 },
      ]),
    );
    expect([
      demo.order.test,
      demo.order.number,
      real.order.test,
      real.order.number,
    ]).toEqual([true, 1, false, 1]);
    const reservations = await prisma.commerceStockReservation.findMany({
      where: { orderId: real.order.id },
    });
    expect(reservations).toEqual([
      expect.objectContaining({
        productId: latte.id,
        quantity: 2,
        status: 'ACTIVE',
      }),
    ]);
    expect(await stockOf(latte.id)).toBe(8);
    expect(await stockOf(water.id)).toBeNull();
  });

  it('los pedidos de prueba no ocupan la capacidad real del comercio', async () => {
    const ctx = await store('capacidad-demo', { maxConcurrentOrders: 1 });
    const p = await product(ctx);
    for (let i = 0; i < 3; i++) {
      await placement.place(
        await storeRow(ctx),
        await accepted(
          ctx,
          pickupBody([{ productId: p.id, quantity: 1 }]),
          'preview',
        ),
        key(),
        'preview',
      );
    }
    // Tres de prueba abiertos y el real igual entra (capacidad 1).
    const real = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    expect(real.order.test).toBe(false);
    await expect(
      place(ctx, pickupBody([{ productId: p.id, quantity: 1 }])),
    ).rejects.toMatchObject({
      response: { code: 'CAPACITY_FULL' },
    });
  });

  it('el consentimiento promocional se guarda aparte, con su versión, y solo si se marcó', async () => {
    const ctx = await store('consent');
    const p = await product(ctx);
    const without = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    const withConsent = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }], {
        consent: { whatsapp: true, email: false },
      }),
    );
    const rows = await prisma.commerceOrder.findMany({
      where: { id: { in: [without.order.id, withConsent.order.id] } },
      orderBy: { number: 'asc' },
    });
    expect(rows[0]).toMatchObject({ promoConsent: null, consentVersion: null });
    expect(rows[1]).toMatchObject({
      promoConsent: { whatsapp: true, email: false },
      consentVersion: 'commerce-checkout-2026-11-v1',
    });
  });

  // ── Idempotencia ──────────────────────────────────────────────────────

  it('misma clave y mismo contenido: el mismo pedido; con otro contenido: conflicto', async () => {
    const ctx = await store('idem');
    const p = await product(ctx, { trackStock: true, stockQuantity: 5 });
    const k = key();
    const body = await accepted(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    const first = await placement.place(await storeRow(ctx), body, k, 'public');
    const retry = await placement.place(await storeRow(ctx), body, k, 'public');
    expect(retry).toEqual({ replayed: true, order: first.order });
    expect(await stockOf(p.id)).toBe(4); // se descontó una sola vez

    const other = await accepted(
      ctx,
      pickupBody([{ productId: p.id, quantity: 2 }]),
    );
    await expect(
      placement.place(await storeRow(ctx), other, k, 'public'),
    ).rejects.toMatchObject({
      response: { code: 'IDEMPOTENCY_KEY_REUSED' },
    });
    expect(
      await prisma.commerceOrder.count({ where: { storeId: ctx.storeId } }),
    ).toBe(1);
  });

  it('doble clic y reintentos: 30 solicitudes simultáneas con la misma clave crean UN pedido', async () => {
    const ctx = await store('dobleclic');
    const p = await product(ctx, { trackStock: true, stockQuantity: 50 });
    const k = key();
    const body = await accepted(
      ctx,
      pickupBody([{ productId: p.id, quantity: 2 }]),
    );
    const row = await storeRow(ctx);
    const { ok, errors } = await settle(
      Array.from({ length: 30 }, () => placement.place(row, body, k, 'public')),
    );
    expect(errors).toEqual([]);
    expect(new Set(ok.map((r) => r.order.id)).size).toBe(1);
    expect(ok.filter((r) => !r.replayed)).toHaveLength(1);
    expect(
      await prisma.commerceOrder.count({ where: { storeId: ctx.storeId } }),
    ).toBe(1);
    expect(await stockOf(p.id)).toBe(48);
  });

  it('HTTP: sin clave de idempotencia no se crea nada', async () => {
    const ctx = await store('sinclave');
    const p = await product(ctx);
    const body = await accepted(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    await http().post(`${P}/checkout/place`).set(ctx.h).send(body).expect(400);
    // Montos del navegador: el DTO los rechaza.
    await http()
      .post(`${P}/checkout/place`)
      .set({ ...ctx.h, 'idempotency-key': key() })
      .send({ ...body, total: '1.00' })
      .expect(400);
    expect(
      await prisma.commerceOrder.count({ where: { storeId: ctx.storeId } }),
    ).toBe(0);
  });

  // ── Precios y validaciones dentro de la transacción ───────────────────

  it('si el precio cambió: 409 PRICE_CHANGED con la cotización nueva y nada creado', async () => {
    const ctx = await store('precio');
    const p = await product(ctx, {
      price: '55.00',
      trackStock: true,
      stockQuantity: 3,
    });
    const k = key();
    const body = await accepted(
      ctx,
      pickupBody([{ productId: p.id, quantity: 2 }]),
    );
    await prisma.commerceProduct.update({
      where: { id: p.id },
      data: { price: '62.00' },
    });
    const res = await http()
      .post(`${P}/checkout/place`)
      .set({ ...ctx.h, 'idempotency-key': k })
      .send(body)
      .expect(409);
    expect(res.body).toMatchObject({
      code: 'PRICE_CHANGED',
      details: { quote: { totals: { total: '124.00' } } },
    });
    expect(
      await prisma.commerceOrder.count({ where: { storeId: ctx.storeId } }),
    ).toBe(0);
    expect(await stockOf(p.id)).toBe(3);
    expect(
      await prisma.commerceIdempotencyKey.count({ where: { key: k } }),
    ).toBe(0);
    // Acepta el total nuevo y confirma: ahora sí.
    const again = await http()
      .post(`${P}/checkout/place`)
      .set({ ...ctx.h, 'idempotency-key': key() })
      .send({ ...body, acceptedQuoteHash: res.body.details.quote.quoteHash })
      .expect(201);
    expect(again.body.order.total).toBe('124.00');
  });

  it('pausa, día cerrado y modalidad apagada: no se crea el pedido; pausar no toca los ya hechos', async () => {
    const ctx = await store('pausa');
    const p = await product(ctx);
    const existing = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    const body = await accepted(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );

    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { ordersPausedAt: new Date(), ordersPausedReason: 'Sin gas' },
    });
    await expect(
      placement.place(await storeRow(ctx), body, key(), 'public'),
    ).rejects.toMatchObject({
      response: { code: 'ORDERS_PAUSED' },
    });
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { ordersPausedAt: null, ordersPausedReason: null },
    });

    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Montevideo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { closedDates: [today] },
    });
    await expect(
      placement.place(await storeRow(ctx), body, key(), 'public'),
    ).rejects.toMatchObject({
      response: { code: 'STORE_CLOSED' },
    });
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { closedDates: [], pickupEnabled: false },
    });
    await expect(
      placement.place(await storeRow(ctx), body, key(), 'public'),
    ).rejects.toMatchObject({
      response: { code: 'MODE_DISABLED' },
    });

    const untouched = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: existing.order.id },
    });
    expect(untouched).toMatchObject({
      status: 'PENDING_ACCEPTANCE',
      version: 0,
    });
    expect(
      await prisma.commerceOrder.count({ where: { storeId: ctx.storeId } }),
    ).toBe(1);
  });

  it('capacidad del comercio: con el máximo alcanzado, 409 CAPACITY_FULL (también en concurrencia)', async () => {
    const ctx = await store('capacidad', { maxConcurrentOrders: 2 });
    const p = await product(ctx);
    const row = await storeRow(ctx);
    const body = await accepted(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    const { ok, errors } = await settle(
      Array.from({ length: 8 }, () =>
        placement.place(row, body, key(), 'public'),
      ),
    );
    expect(ok).toHaveLength(2);
    expect(errors.map((e) => e.code)).toEqual(Array(6).fill('CAPACITY_FULL'));
    // Rechazar uno libera capacidad.
    const first = ok[0].order;
    await act(ctx, first.id, {
      action: 'REJECT',
      version: 0,
      reason: 'TOO_BUSY',
    }).expect(200);
    const fresh = await accepted(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    await placement.place(await storeRow(ctx), fresh, key(), 'public');
    expect(
      await prisma.commerceOrder.count({
        where: { storeId: ctx.storeId, status: 'PENDING_ACCEPTANCE' },
      }),
    ).toBe(2);
  });

  it('delivery: barrio cubierto guarda dirección, barrio y tarifa; fuera de cobertura no se crea', async () => {
    const ctx = await store('delivery');
    const p = await product(ctx, { price: '400.00' });
    const covered = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }], {
        fulfillment: 'DELIVERY',
        paymentMethod: 'CASH_ON_DELIVERY',
        delivery: DELIVERY,
      }),
    );
    expect(covered.order.total).toBe('480.00');
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: covered.order.id },
    });
    expect(row.deliveryAddress).toMatchObject({
      text: 'Benito Blanco 1000',
      apartment: 'Apto 3',
      neighborhood: { name: 'Pocitos' },
      zone: { id: ctx.zoneId, name: 'Pocitos', fee: '80.00' },
    });
    await expect(
      place(
        ctx,
        pickupBody([{ productId: p.id, quantity: 1 }], {
          fulfillment: 'DELIVERY',
          paymentMethod: 'CASH_ON_DELIVERY',
          delivery: { ...DELIVERY, ...CARRASCO },
        }),
      ),
    ).rejects.toMatchObject({ response: { code: 'NOT_COVERED' } });
    // La zona deja de cubrir entre la cotización y la confirmación.
    const body = await accepted(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }], {
        fulfillment: 'DELIVERY',
        paymentMethod: 'CASH_ON_DELIVERY',
        delivery: DELIVERY,
      }),
    );
    await prisma.commerceDeliveryZone.update({
      where: { id: ctx.zoneId },
      data: { active: false },
    });
    await expect(
      placement.place(await storeRow(ctx), body, key(), 'public'),
    ).rejects.toMatchObject({
      response: { code: 'NOT_COVERED' },
    });
    expect(
      await prisma.commerceOrder.count({ where: { storeId: ctx.storeId } }),
    ).toBe(1);
  });

  // ── Stock y concurrencia ──────────────────────────────────────────────

  it('dos compradores, la última unidad: uno la lleva, el otro recibe OUT_OF_STOCK', async () => {
    const ctx = await store('ultima');
    const p = await product(ctx, { trackStock: true, stockQuantity: 1 });
    const row = await storeRow(ctx);
    const a = await accepted(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    const b = await accepted(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }], {
        buyer: { name: 'Beto', phone: '098 765 432', orderedFor: 'SELF' },
      }),
    );
    const { ok, errors } = await settle([
      placement.place(row, a, key(), 'public'),
      placement.place(row, b, key(), 'public'),
    ]);
    expect(ok).toHaveLength(1);
    expect(errors.map((e) => e.code)).toEqual(['OUT_OF_STOCK']);
    expect(await stockOf(p.id)).toBe(0);
    expect(
      await prisma.commerceStockReservation.count({
        where: { productId: p.id },
      }),
    ).toBe(1);
  });

  it('20 compras simultáneas contra 5 unidades: exactamente 5 pedidos, stock en 0, nunca negativo', async () => {
    const ctx = await store('veinte');
    const p = await product(ctx, { trackStock: true, stockQuantity: 5 });
    const row = await storeRow(ctx);
    // 20 compradores distintos (cada celular puede tener hasta 3 pendientes).
    const bodies = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        accepted(
          ctx,
          pickupBody([{ productId: p.id, quantity: 1 }], { buyer: buyerN(i) }),
        ),
      ),
    );
    const { ok, errors } = await settle(
      bodies.map((body) => placement.place(row, body, key(), 'public')),
    );
    expect(ok).toHaveLength(5);
    expect(errors).toHaveLength(15);
    expect(new Set(errors.map((e) => e.code))).toEqual(
      new Set(['OUT_OF_STOCK']),
    );
    expect(await stockOf(p.id)).toBe(0);
    const numbers = ok.map((r) => r.order.number).sort((x, y) => x - y);
    expect(numbers).toEqual([1, 2, 3, 4, 5]); // números públicos sin huecos ni repetidos
    expect(
      await prisma.commerceStockReservation.aggregate({
        where: { productId: p.id },
        _sum: { quantity: true },
      }),
    ).toMatchObject({ _sum: { quantity: 5 } });
  });

  it('variantes: el stock es de la variante y se suman todas las líneas que la usan', async () => {
    const ctx = await store('variantes');
    const { product: p, variant, options } = await variantProduct(ctx, 3);
    const [lisa, logo] = [
      options.find((o) => o.name === 'Lisa')!,
      options.find((o) => o.name === 'Logo')!,
    ];
    // 2 + 2 de la misma variante con estampas distintas = 4 > 3.
    await expect(
      place(
        ctx,
        pickupBody([
          {
            productId: p.id,
            variantId: variant.id,
            optionIds: [lisa.id],
            quantity: 2,
          },
          {
            productId: p.id,
            variantId: variant.id,
            optionIds: [logo.id],
            quantity: 2,
          },
        ]),
      ),
    ).rejects.toMatchObject({ response: { code: 'OUT_OF_STOCK' } });
    expect(await variantStock(variant.id)).toBe(3);

    const ok = await place(
      ctx,
      pickupBody([
        {
          productId: p.id,
          variantId: variant.id,
          optionIds: [lisa.id],
          quantity: 1,
        },
        {
          productId: p.id,
          variantId: variant.id,
          optionIds: [logo.id],
          quantity: 2,
        },
      ]),
    );
    expect(ok.order.total).toBe('1750.00'); // 550 + 2 × (550 + 50)
    expect(await variantStock(variant.id)).toBe(0);
    expect(await stockOf(p.id)).toBeNull(); // el producto no tiene stock propio
    const reservations = await prisma.commerceStockReservation.findMany({
      where: { orderId: ok.order.id },
    });
    expect(reservations).toEqual([
      expect.objectContaining({ variantId: variant.id, quantity: 3 }),
    ]);
  });

  // ── Transiciones ──────────────────────────────────────────────────────

  it('retiro de punta a punta con efectivo: aceptar → preparar → listo → retirado → cobrar → completar', async () => {
    const ctx = await store('retiro');
    const p = await product(ctx, { trackStock: true, stockQuantity: 4 });
    const { order } = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 2 }]),
    );

    let r = await act(ctx, order.id, { action: 'ACCEPT', version: 0 }).expect(
      200,
    );
    expect(r.body).toMatchObject({
      status: 'ACCEPTED',
      payment: { status: 'PENDING', canConfirmCash: true },
    });
    expect(r.body.stock).toMatchObject({ reservedUnits: 0, consumedUnits: 2 });
    r = await act(ctx, order.id, {
      action: 'START_PREPARING',
      version: r.body.version,
    }).expect(200);
    r = await act(ctx, order.id, {
      action: 'MARK_READY',
      version: r.body.version,
    }).expect(200);
    r = await act(ctx, order.id, {
      action: 'MARK_PICKED_UP',
      version: r.body.version,
    }).expect(200);
    expect(r.body.status).toBe('PICKED_UP');
    // Sin cobrar no se completa.
    const blocked = await act(ctx, order.id, {
      action: 'COMPLETE',
      version: r.body.version,
    }).expect(422);
    expect(blocked.body.code ?? blocked.body.message).toBeDefined();
    r = await http()
      .post(`${O}/${order.id}/payment/cash`)
      .set(ctx.h)
      .send({ version: r.body.version })
      .expect(200);
    expect(r.body.payment).toMatchObject({
      status: 'PAID',
      confirmedBy: expect.any(String),
    });
    r = await act(ctx, order.id, {
      action: 'COMPLETE',
      version: r.body.version,
    }).expect(200);
    expect(r.body.status).toBe('COMPLETED');

    const types = (
      await prisma.commerceOrderOutbox.findMany({
        where: { orderId: order.id },
        orderBy: { createdAt: 'asc' },
      })
    ).map((o) => o.type);
    expect(types).toEqual([
      'order_created',
      'order_accepted',
      'order_preparing',
      'order_ready',
      'order_fulfilled',
      'payment_confirmed',
      'order_completed',
    ]);
    const completed = await prisma.commerceOrderOutbox.findFirstOrThrow({
      where: { orderId: order.id, type: 'order_completed' },
    });
    // Contrato para la fidelización: claves para acreditar una vez y revertir.
    expect(completed.payload).toMatchObject({
      orderId: order.id,
      businessId: ctx.biz,
      total: '240.00',
      paymentStatus: 'PAID',
      status: 'COMPLETED',
      loyalty: {
        eligible: false, // pedido de prueba e invitado: nunca suma
        claimKey: `commerce_order_reward:${order.id}`,
        reversalKey: `commerce_order_reward_reversal:${order.id}`,
      },
    });
    expect(await stockOf(p.id)).toBe(2); // consumido: no vuelve
    const audit = await prisma.auditLog.findMany({
      where: { businessId: ctx.biz, entityId: order.id },
    });
    expect(audit.map((a) => a.action)).toEqual([
      'COMMERCE_ORDER_CASH_CONFIRMED',
    ]);
  });

  it('delivery de punta a punta, con estado de entrega propio', async () => {
    const ctx = await store('entrega');
    const p = await product(ctx, { price: '400.00' });
    const { order } = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }], {
        fulfillment: 'DELIVERY',
        paymentMethod: 'CASH_ON_DELIVERY',
        delivery: DELIVERY,
      }),
    );
    let r = await act(ctx, order.id, { action: 'ACCEPT', version: 0 }).expect(
      200,
    );
    expect(r.body.deliveryStatus).toBe('NOT_STARTED');
    // Retiro y delivery no comparten pasos.
    await act(ctx, order.id, {
      action: 'MARK_READY',
      version: r.body.version,
    }).expect(422);
    r = await act(ctx, order.id, {
      action: 'DISPATCH',
      version: r.body.version,
    }).expect(200);
    expect(r.body.deliveryStatus).toBe('OUT_FOR_DELIVERY');
    r = await act(ctx, order.id, {
      action: 'MARK_DELIVERED',
      version: r.body.version,
    }).expect(200);
    expect(r.body).toMatchObject({
      status: 'DELIVERED',
      deliveryStatus: 'DELIVERED',
    });
  });

  it('transiciones prohibidas, versión vieja y doble clic', async () => {
    const ctx = await store('prohibidas');
    const p = await product(ctx);
    const { order } = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    // Saltear la aceptación.
    await act(ctx, order.id, { action: 'MARK_READY', version: 0 }).expect(409);
    // Rechazar sin motivo.
    await act(ctx, order.id, { action: 'REJECT', version: 0 }).expect(422);
    // Doble clic en "Aceptar": el segundo devuelve el pedido ya aceptado.
    const [one, two] = await Promise.all([
      act(ctx, order.id, { action: 'ACCEPT', version: 0 }),
      act(ctx, order.id, { action: 'ACCEPT', version: 0 }),
    ]);
    expect([one.status, two.status]).toEqual([200, 200]);
    expect(
      await prisma.commerceOrderEvent.count({
        where: { orderId: order.id, type: 'order_accepted' },
      }),
    ).toBe(1);
    // Otra persona ya lo movió: versión vieja → 409 con el estado actual.
    await act(ctx, order.id, { action: 'START_PREPARING', version: 1 }).expect(
      200,
    );
    const stale = await act(ctx, order.id, {
      action: 'MARK_READY',
      version: 1,
    }).expect(409);
    expect(stale.body).toMatchObject({
      code: 'ORDER_CHANGED',
      details: { status: 'PREPARING' },
    });
    // Un pedido final no vuelve atrás.
    await act(ctx, order.id, {
      action: 'CANCEL',
      version: 2,
      reason: 'OTHER',
    }).expect(200);
    await act(ctx, order.id, { action: 'ACCEPT', version: 3 }).expect(409);
    // Transiciones nunca por GET.
    await http().get(`${O}/${order.id}/actions`).set(ctx.h).expect(404);
  });

  it('cancelar un pedido cobrado deja la devolución pendiente (sin simularla) y se registra a mano', async () => {
    const ctx = await store('devolucion');
    const p = await product(ctx, { trackStock: true, stockQuantity: 3 });
    const { order } = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    await act(ctx, order.id, { action: 'ACCEPT', version: 0 }).expect(200);
    await http()
      .post(`${O}/${order.id}/payment/cash`)
      .set(ctx.h)
      .send({ version: 1 })
      .expect(200);
    const r = await act(ctx, order.id, {
      action: 'CANCEL',
      version: 2,
      reason: 'OUT_OF_STOCK',
      note: 'Se cortó la luz',
    }).expect(200);
    expect(r.body).toMatchObject({
      status: 'CANCELLED',
      needsAttention: 'REFUND_REQUIRED',
      payment: { status: 'REFUND_PENDING', canMarkRefunded: true },
      close: { reason: 'OUT_OF_STOCK', note: 'Se cortó la luz', by: 'STAFF' },
    });
    expect(await stockOf(p.id)).toBe(3); // aceptado sin preparar: vuelve al stock
    expect(
      await prisma.commerceOrderOutbox.count({
        where: { orderId: order.id, type: 'refund_required' },
      }),
    ).toBe(1);
    const done = await http()
      .post(`${O}/${order.id}/payment/refunded`)
      .set(ctx.h)
      .send({ version: r.body.version })
      .expect(200);
    expect(done.body).toMatchObject({
      needsAttention: null,
      payment: { status: 'REFUNDED', refundedBy: expect.any(String) },
    });
    const audit = await prisma.auditLog.findMany({
      where: { entityId: order.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual([
      'COMMERCE_ORDER_CASH_CONFIRMED',
      'COMMERCE_ORDER_CANCELLED',
      'COMMERCE_ORDER_REFUND_RECORDED',
    ]);
  });

  it('cancelar después de preparar: el stock vuelve solo si el comercio lo pide', async () => {
    const ctx = await store('restock');
    const p = await product(ctx, { trackStock: true, stockQuantity: 5 });
    const a = await place(ctx, pickupBody([{ productId: p.id, quantity: 2 }]));
    const b = await place(ctx, pickupBody([{ productId: p.id, quantity: 1 }]));
    for (const o of [a.order, b.order]) {
      await act(ctx, o.id, { action: 'ACCEPT', version: 0 }).expect(200);
      await act(ctx, o.id, { action: 'START_PREPARING', version: 1 }).expect(
        200,
      );
    }
    expect(await stockOf(p.id)).toBe(2);
    await act(ctx, a.order.id, {
      action: 'CANCEL',
      version: 2,
      reason: 'OTHER',
    }).expect(200);
    expect(await stockOf(p.id)).toBe(2); // comida preparada: no vuelve
    await act(ctx, b.order.id, {
      action: 'CANCEL',
      version: 2,
      reason: 'OTHER',
      restock: true,
    }).expect(200);
    expect(await stockOf(p.id)).toBe(3);
  });

  // ── Efectivo ──────────────────────────────────────────────────────────

  it('cobro en efectivo: 6 confirmaciones simultáneas dejan un solo registro y un solo evento', async () => {
    const ctx = await store('cobro');
    const p = await product(ctx);
    const { order } = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        http()
          .post(`${O}/${order.id}/payment/cash`)
          .set(ctx.h)
          .send({ version: 0 }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(200));
    expect(
      await prisma.commercePayment.count({ where: { orderId: order.id } }),
    ).toBe(1);
    expect(
      await prisma.commerceOrderEvent.count({
        where: { orderId: order.id, type: 'payment_confirmed' },
      }),
    ).toBe(1);
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row).toMatchObject({
      paymentStatus: 'PAID',
      paymentConfirmedById: ctx.owner,
      status: 'PENDING_ACCEPTANCE',
    });
    // Cobrar no cambia la operación.
  });

  it('permisos: operador opera pero no cancela ni cobra sin permiso; visualizador solo mira enmascarado', async () => {
    const ctx = await store('permisos');
    const p = await product(ctx);
    const operator = await member(ctx, MembershipRole.OPERATOR, 'op');
    const viewer = await member(ctx, MembershipRole.VIEWER, 'vi');
    const { order } = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );

    const seen = await http().get(`${O}/${order.id}`).set(viewer.h).expect(200);
    expect(seen.body.buyer).toMatchObject({ phone: '•••• 456', masked: true });
    expect(seen.body.actions).toEqual([]);
    await act(ctx, order.id, { action: 'ACCEPT', version: 0 }, viewer.h).expect(
      403,
    );
    await http()
      .post(`${O}/${order.id}/payment/cash`)
      .set(viewer.h)
      .send({ version: 0 })
      .expect(403);

    await act(
      ctx,
      order.id,
      { action: 'ACCEPT', version: 0 },
      operator.h,
    ).expect(200);
    await act(
      ctx,
      order.id,
      { action: 'CANCEL', version: 1, reason: 'OTHER' },
      operator.h,
    ).expect(403);
    await http()
      .post(`${O}/${order.id}/payment/cash`)
      .set(operator.h)
      .send({ version: 1 })
      .expect(403);
    await http()
      .patch(`${O}/settings`)
      .set(operator.h)
      .send({ operatorsCanConfirmCash: true })
      .expect(403);

    // El dueño habilita explícitamente a los operadores a cobrar.
    await http()
      .patch(`${O}/settings`)
      .set(ctx.h)
      .send({ operatorsCanConfirmCash: true })
      .expect(200);
    const paid = await http()
      .post(`${O}/${order.id}/payment/cash`)
      .set(operator.h)
      .send({ version: 1 })
      .expect(200);
    expect(paid.body.payment).toMatchObject({ status: 'PAID' });
    expect(
      (
        await prisma.commerceOrder.findUniqueOrThrow({
          where: { id: order.id },
        })
      ).paymentConfirmedById,
    ).toBe(operator.id);
    const settingsAudit = await prisma.auditLog.findFirstOrThrow({
      where: { businessId: ctx.biz, action: 'COMMERCE_ORDER_SETTINGS_UPDATED' },
    });
    expect(settingsAudit.actorUserId).toBe(ctx.owner);
  });

  it('aislamiento entre comercios: un pedido de otro negocio es 404 en todas las rutas', async () => {
    const a = await store('tenantA');
    const b = await store('tenantB');
    const p = await product(a);
    const { order } = await place(
      a,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    await http().get(`${O}/${order.id}`).set(b.h).expect(404);
    await act(b, order.id, { action: 'ACCEPT', version: 0 }).expect(404);
    await http()
      .post(`${O}/${order.id}/payment/cash`)
      .set(b.h)
      .send({ version: 0 })
      .expect(404);
    const list = await http().get(`${O}?view=all`).set(b.h).expect(200);
    expect(list.body.orders).toEqual([]);
    // Un producto de otra tienda no se puede pedir.
    await expect(
      place(b, pickupBody([{ productId: p.id, quantity: 1 }])),
    ).rejects.toMatchObject({
      response: { code: 'CART_INVALID' },
    });
    expect(
      (
        await prisma.commerceOrder.findUniqueOrThrow({
          where: { id: order.id },
        })
      ).status,
    ).toBe('PENDING_ACCEPTANCE');
  });

  it('la tienda pública no acepta pedidos mientras PUBLIC_CART_ENABLED esté apagado', async () => {
    const ctx = await store('publica');
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { subdomain: `pub${s.slice(0, 6)}`, status: 'ACTIVE' },
    });
    await http()
      .post(`/public/stores/pub${s.slice(0, 6)}/checkout/place`)
      .set('idempotency-key', key())
      .send({ lines: [], acceptedQuoteHash: 'a'.repeat(64) })
      .expect(404);
    // Con un cuerpo inválido también 404 (no 400): no delata que la ruta existe.
    await http()
      .post(`/public/stores/pub${s.slice(0, 6)}/checkout/place`)
      .send({ total: '1' })
      .expect(404);
    await http()
      .post('/public/stores/no-existe/checkout/quote')
      .send({ x: 1 })
      .expect(404);
  });

  it('límite de pedidos pendientes por celular (canal público) y trampa para bots', async () => {
    const ctx = await store('abuso', { status: 'ACTIVE' });
    const p = await product(ctx);
    const body = pickupBody([{ productId: p.id, quantity: 1 }]);
    for (let i = 0; i < 3; i++) await place(ctx, body, key(), 'public');
    await expect(place(ctx, body, key(), 'public')).rejects.toMatchObject({
      response: { code: 'TOO_MANY_PENDING' },
    });
    await expect(
      placement.place(
        await storeRow(ctx),
        { ...(await accepted(ctx, body)), website: 'spam' },
        key(),
        'public',
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  // ── Vencimientos ──────────────────────────────────────────────────────

  it('un pedido sin respuesta vence a tiempo y libera el stock; uno aceptado nunca vence', async () => {
    const ctx = await store('vence');
    const p = await product(ctx, { trackStock: true, stockQuantity: 5 });
    const waiting = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 2 }]),
    );
    const taken = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    await act(ctx, taken.order.id, { action: 'ACCEPT', version: 0 }).expect(
      200,
    );
    expect(await stockOf(p.id)).toBe(2);

    const early = await lifecycle.sweep({
      storeId: ctx.storeId,
      now: new Date(Date.now() + 19 * 60_000),
    });
    expect(early.expired).toBe(0);
    const late = new Date(Date.now() + 21 * 60_000);
    expect(
      (await lifecycle.sweep({ storeId: ctx.storeId, now: late })).expired,
    ).toBe(1);
    expect(
      (await lifecycle.sweep({ storeId: ctx.storeId, now: late })).expired,
    ).toBe(0); // idempotente

    const expired = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: waiting.order.id },
      include: { reservations: true },
    });
    expect(expired).toMatchObject({
      status: 'EXPIRED',
      paymentStatus: 'VOIDED',
      closedBy: 'SYSTEM',
      closeReason: 'NO_RESPONSE',
    });
    expect(expired.reservations[0]).toMatchObject({
      status: 'RELEASED',
      releaseReason: 'EXPIRED',
    });
    expect(await stockOf(p.id)).toBe(4);
    expect(
      (
        await prisma.commerceOrder.findUniqueOrThrow({
          where: { id: taken.order.id },
        })
      ).status,
    ).toBe('ACCEPTED');
    expect(
      await prisma.commerceOrderOutbox.count({
        where: { orderId: waiting.order.id, type: 'order_expired' },
      }),
    ).toBe(1);
  });

  it('vencimientos simultáneos y vencimiento contra rechazo: el stock se libera exactamente una vez', async () => {
    const ctx = await store('carrera');
    const p = await product(ctx, { trackStock: true, stockQuantity: 10 });
    const placed: PlaceOrderResult[] = [];
    for (let i = 0; i < 4; i++)
      placed.push(
        await place(
          ctx,
          pickupBody([{ productId: p.id, quantity: 2 }], { buyer: buyerN(i) }),
        ),
      );
    expect(await stockOf(p.id)).toBe(2);
    const late = new Date(Date.now() + 25 * 60_000);
    // 6 barridos a la vez + el comercio rechazando uno en el mismo instante.
    await Promise.all([
      ...Array.from({ length: 6 }, () =>
        lifecycle.sweep({ storeId: ctx.storeId, now: late }),
      ),
      act(ctx, placed[0].order.id, {
        action: 'REJECT',
        version: 0,
        reason: 'TOO_BUSY',
      }),
      ...placed.map((o) => lifecycle.expireOne(o.order.id, late)),
    ]);
    expect(await stockOf(p.id)).toBe(10);
    const rows = await prisma.commerceOrder.findMany({
      where: { storeId: ctx.storeId },
    });
    expect(
      rows.every((r) => r.status === 'EXPIRED' || r.status === 'REJECTED'),
    ).toBe(true);
    const released = await prisma.commerceStockReservation.findMany({
      where: { productId: p.id },
    });
    expect(released.map((r) => r.status)).toEqual(Array(4).fill('RELEASED'));
    for (const o of rows) {
      const closing = await prisma.commerceOrderEvent.count({
        where: {
          orderId: o.id,
          type: { in: ['order_expired', 'order_rejected'] },
        },
      });
      expect(closing).toBe(1);
    }
  });

  it('un pedido cobrado sin respuesta NO vence: queda marcado para gestionarlo, una sola vez', async () => {
    const ctx = await store('cobradosinrespuesta');
    const p = await product(ctx, { trackStock: true, stockQuantity: 2 });
    const { order } = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    await http()
      .post(`${O}/${order.id}/payment/cash`)
      .set(ctx.h)
      .send({ version: 0 })
      .expect(200);
    const late = new Date(Date.now() + 60 * 60_000);
    const results = await Promise.all(
      [1, 2, 3].map(() => lifecycle.sweep({ storeId: ctx.storeId, now: late })),
    );
    expect(results.reduce((n, r) => n + r.expired, 0)).toBe(0);
    expect(results.reduce((n, r) => n + r.flaggedPaidUnanswered, 0)).toBe(1);
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row).toMatchObject({
      status: 'PENDING_ACCEPTANCE',
      paymentStatus: 'PAID',
      needsAttention: 'PAID_UNANSWERED',
    });
    expect(await stockOf(p.id)).toBe(1);
    // Aceptarlo limpia la alerta.
    const accepted2 = await act(ctx, order.id, {
      action: 'ACCEPT',
      version: row.version,
    }).expect(200);
    expect(accepted2.body.needsAttention).toBeNull();
  });

  it('la bandeja barre los vencidos sin depender de Redis', async () => {
    const ctx = await store('bandeja');
    const p = await product(ctx);
    const { order } = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    await prisma.commerceOrder.update({
      where: { id: order.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const list = await http().get(`${O}?view=new`).set(ctx.h).expect(200);
    expect(list.body.orders).toEqual([]);
    expect(
      (
        await prisma.commerceOrder.findUniqueOrThrow({
          where: { id: order.id },
        })
      ).status,
    ).toBe('EXPIRED');
  });

  it('reconciliación: una reserva activa en un pedido cerrado se libera y queda como anomalía', async () => {
    const ctx = await store('huerfana');
    const p = await product(ctx, { trackStock: true, stockQuantity: 3 });
    const { order } = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    // Simula una inconsistencia (no la produce el código): pedido cerrado con reserva activa.
    await prisma.commerceOrder.update({
      where: { id: order.id },
      data: { status: 'CANCELLED' },
    });
    const r = await lifecycle.sweep({ storeId: ctx.storeId });
    expect(r.reconciledReservations).toBe(1);
    expect(await stockOf(p.id)).toBe(3);
    expect(
      (await lifecycle.sweep({ storeId: ctx.storeId })).reconciledReservations,
    ).toBe(0);
  });

  // ── Pagos simulados (proveedor online solo en tests) ──────────────────

  it('pago online simulado: aprobado una vez, duplicado sin efecto, monto distinto no avanza', async () => {
    const ctx = await store('online');
    const p = await product(ctx, {
      price: '400.00',
      trackStock: true,
      stockQuantity: 3,
    });
    const online = pickupBody([{ productId: p.id, quantity: 1 }], {
      fulfillment: 'DELIVERY',
      paymentMethod: 'MERCADO_PAGO',
      delivery: DELIVERY,
    });
    const { order } = await place(ctx, online);
    expect(order).toMatchObject({
      status: 'PENDING_PAYMENT',
      paymentStatus: 'PENDING',
    });

    const result = {
      orderId: order.id,
      providerPaymentId: `sim-${key()}`,
      status: 'APPROVED' as const,
      amount: '480.00',
      currency: 'UYU',
    };
    expect(await payments.applyProviderResult(result)).toBe('PAID');
    expect(await payments.applyProviderResult(result)).toBe('DUPLICATE');
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row).toMatchObject({
      status: 'PENDING_ACCEPTANCE',
      paymentStatus: 'PAID',
    });
    expect(
      await prisma.commerceOrderEvent.count({
        where: { orderId: order.id, type: 'payment_confirmed' },
      }),
    ).toBe(1);
    // Un segundo pago aprobado para el mismo pedido: alerta, no doble cobro silencioso.
    expect(
      await payments.applyProviderResult({
        ...result,
        providerPaymentId: `sim-${key()}`,
      }),
    ).toBe('DUPLICATE_PAYMENT');

    const other = await place(ctx, online);
    expect(
      await payments.applyProviderResult({
        ...result,
        orderId: other.order.id,
        providerPaymentId: `sim-${key()}`,
        amount: '1.00',
      }),
    ).toBe('AMOUNT_MISMATCH');
    expect(
      await prisma.commerceOrder.findUniqueOrThrow({
        where: { id: other.order.id },
      }),
    ).toMatchObject({
      status: 'PENDING_PAYMENT',
      paymentStatus: 'PENDING',
      needsAttention: 'AMOUNT_MISMATCH',
    });
  });

  it('pago tardío: no revive un pedido vencido, entra a conciliación con devolución pendiente', async () => {
    const ctx = await store('tardio');
    const p = await product(ctx, {
      price: '400.00',
      trackStock: true,
      stockQuantity: 2,
    });
    const { order } = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }], {
        fulfillment: 'DELIVERY',
        paymentMethod: 'MERCADO_PAGO',
        delivery: DELIVERY,
      }),
    );
    expect(
      await lifecycle.expireOne(order.id, new Date(Date.now() + 16 * 60_000)),
    ).toBe(true);
    expect(await stockOf(p.id)).toBe(2);
    const outcome = await payments.applyProviderResult({
      orderId: order.id,
      providerPaymentId: `sim-${key()}`,
      status: 'APPROVED',
      amount: '480.00',
      currency: 'UYU',
    });
    expect(outcome).toBe('PAID_AFTER_CLOSE');
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row).toMatchObject({
      status: 'EXPIRED',
      paymentStatus: 'REFUND_PENDING',
      needsAttention: 'PAID_AFTER_CLOSE',
    });
    expect(await stockOf(p.id)).toBe(2); // no se volvió a reservar nada
    expect(
      await prisma.commerceOrderOutbox.count({
        where: { orderId: order.id, type: 'refund_required' },
      }),
    ).toBe(1);
  });

  it('un pago en proceso impide el vencimiento; si después falla, vence normalmente', async () => {
    const ctx = await store('proceso');
    const p = await product(ctx, { price: '400.00' });
    const { order } = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }], {
        fulfillment: 'DELIVERY',
        paymentMethod: 'MERCADO_PAGO',
        delivery: DELIVERY,
      }),
    );
    const pid = `sim-${key()}`;
    expect(
      await payments.applyProviderResult({
        orderId: order.id,
        providerPaymentId: pid,
        status: 'IN_PROCESS',
        amount: '480.00',
        currency: 'UYU',
      }),
    ).toBe('PROCESSING');
    const late = new Date(Date.now() + 30 * 60_000);
    expect(await lifecycle.expireOne(order.id, late)).toBe(false);
    expect(
      await payments.applyProviderResult({
        orderId: order.id,
        providerPaymentId: pid,
        status: 'REJECTED',
        amount: '480.00',
        currency: 'UYU',
      }),
    ).toBe('FAILED');
    expect(await lifecycle.expireOne(order.id, late)).toBe(true);
  });

  it('el proveedor simulado no puede existir en producción', () => {
    expect(() =>
      onlinePaymentProviderFromEnv({
        COMMERCE_PAYMENTS_SIMULATED: '1',
        NODE_ENV: 'production',
      }),
    ).toThrow(/producción/);
    expect(onlinePaymentProviderFromEnv({ NODE_ENV: 'production' })).toBeNull();
    expect(onlinePaymentProviderFromEnv({})).toBeNull();
  });

  // ── Snapshot histórico ────────────────────────────────────────────────

  it('cambiar precio, nombre, adicional o tarifa después no altera el pedido', async () => {
    const ctx = await store('snapshot');
    const { product: p, variant, options } = await variantProduct(ctx, 5);
    const logo = options.find((o) => o.name === 'Logo')!;
    const { order } = await place(
      ctx,
      pickupBody(
        [
          {
            productId: p.id,
            variantId: variant.id,
            optionIds: [logo.id],
            quantity: 1,
          },
        ],
        {
          fulfillment: 'DELIVERY',
          paymentMethod: 'CASH_ON_DELIVERY',
          delivery: DELIVERY,
        },
      ),
    );
    const before = await http().get(`${O}/${order.id}`).set(ctx.h).expect(200);

    await prisma.commerceProduct.update({
      where: { id: p.id },
      data: {
        name: 'Remera nueva',
        status: 'ARCHIVED',
        archivedAt: new Date(),
      },
    });
    await prisma.commerceProductVariant.update({
      where: { id: variant.id },
      data: { price: '999.00', name: 'Mediana' },
    });
    await prisma.commerceModifierOption.update({
      where: { id: logo.id },
      data: { name: 'Logo XL', priceDelta: '300.00' },
    });
    await prisma.commerceDeliveryZone.update({
      where: { id: ctx.zoneId },
      data: { fee: '200.00', name: 'Pocitos caro' },
    });

    const after = await http().get(`${O}/${order.id}`).set(ctx.h).expect(200);
    expect(after.body.items).toEqual(before.body.items);
    expect(after.body.totals).toEqual(before.body.totals);
    expect(after.body.deliveryAddress).toEqual(before.body.deliveryAddress);
    expect(after.body.items[0]).toMatchObject({
      productName: 'Remera',
      variantName: 'M',
      unitPrice: '600.00',
      options: [expect.objectContaining({ name: 'Logo', priceDelta: '50.00' })],
    });
    expect(after.body.totals).toMatchObject({
      deliveryFee: '80.00',
      total: '680.00',
    });
  });

  // ── Solicitudes del comprador ─────────────────────────────────────────

  it('solicitudes: cancelación aceptada cancela; arrepentimiento sobre cobrado pide devolución; rechazar exige motivo', async () => {
    const ctx = await store('solicitudes');
    const p = await product(ctx);
    const a = await place(ctx, pickupBody([{ productId: p.id, quantity: 1 }]));
    await act(ctx, a.order.id, { action: 'ACCEPT', version: 0 }).expect(200);
    const cancelReq = await orders.openRequest(
      a.order.id,
      'CANCELLATION',
      'Me equivoqué',
    );
    await http()
      .post(`${O}/${a.order.id}/requests/${cancelReq.id}/decision`)
      .set(ctx.h)
      .send({ decision: 'DECLINE', version: 1 })
      .expect(422);
    const accepted3 = await http()
      .post(`${O}/${a.order.id}/requests/${cancelReq.id}/decision`)
      .set(ctx.h)
      .send({ decision: 'ACCEPT', version: 1 })
      .expect(200);
    expect(accepted3.body).toMatchObject({
      status: 'CANCELLED',
      close: { reason: 'BUYER_REQUEST' },
    });
    expect(accepted3.body.requests[0]).toMatchObject({
      status: 'ACCEPTED',
      canDecide: false,
    });

    const b = await place(ctx, pickupBody([{ productId: p.id, quantity: 1 }]));
    for (const [action, v] of [
      ['ACCEPT', 0],
      ['MARK_READY', 1],
      ['MARK_PICKED_UP', 2],
    ] as const) {
      await act(ctx, b.order.id, { action, version: v }).expect(200);
    }
    await http()
      .post(`${O}/${b.order.id}/payment/cash`)
      .set(ctx.h)
      .send({ version: 3 })
      .expect(200);
    await act(ctx, b.order.id, { action: 'COMPLETE', version: 4 }).expect(200);
    const withdrawal = await orders.openRequest(b.order.id, 'WITHDRAWAL', null);
    expect(withdrawal.outOfTerm).toBe(false);
    const decided = await http()
      .post(`${O}/${b.order.id}/requests/${withdrawal.id}/decision`)
      .set(ctx.h)
      .send({ decision: 'ACCEPT', version: 5 })
      .expect(200);
    expect(decided.body).toMatchObject({
      status: 'COMPLETED',
      payment: { status: 'REFUND_PENDING' },
      needsAttention: 'REFUND_REQUIRED',
    });
    expect(
      await prisma.commerceOrderOutbox.count({
        where: { orderId: b.order.id, type: 'refund_required' },
      }),
    ).toBe(1);
  });

  // ── Bandeja ───────────────────────────────────────────────────────────

  it('bandeja: vistas, filtros por modalidad y búsqueda; contadores y alerta de demora', async () => {
    const ctx = await store('vistas');
    const p = await product(ctx, { price: '400.00' });
    const pick = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    const deliv = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }], {
        buyer: {
          name: 'Carla Gómez',
          phone: '091 222 333',
          orderedFor: 'SELF',
        },
        fulfillment: 'DELIVERY',
        paymentMethod: 'CASH_ON_DELIVERY',
        delivery: DELIVERY,
      }),
    );
    await act(ctx, deliv.order.id, { action: 'ACCEPT', version: 0 }).expect(
      200,
    );
    await prisma.commerceOrder.update({
      where: { id: pick.order.id },
      data: { placedAt: new Date(Date.now() - 6 * 60_000) },
    });

    const fresh = await http().get(`${O}?view=new`).set(ctx.h).expect(200);
    expect(
      fresh.body.orders.map((o: Body) => [o.number, o.late, o.primaryAction]),
    ).toEqual([[1, true, 'ACCEPT']]);
    expect(fresh.body.counts).toMatchObject({ new: 1, active: 1, ready: 0 });
    const active = await http()
      .get(`${O}?view=active&fulfillment=DELIVERY`)
      .set(ctx.h)
      .expect(200);
    expect(
      active.body.orders.map((o: Body) => [
        o.number,
        o.neighborhood,
        o.paymentLabel,
      ]),
    ).toEqual([[2, 'Pocitos', 'Pendiente de cobro']]);
    const search = await http()
      .get(`${O}?view=all&q=carla`)
      .set(ctx.h)
      .expect(200);
    expect(search.body.orders.map((o: Body) => o.number)).toEqual([2]);
    const byNumber = await http()
      .get(`${O}?view=all&q=%231`)
      .set(ctx.h)
      .expect(200);
    expect(byNumber.body.orders.map((o: Body) => o.number)).toEqual([1]);
  });

  it('configuración: la alerta va antes del vencimiento y cambiar plazos no toca pedidos hechos', async () => {
    const ctx = await store('config');
    const p = await product(ctx);
    const { order } = await place(
      ctx,
      pickupBody([{ productId: p.id, quantity: 1 }]),
    );
    const before = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    await http()
      .patch(`${O}/settings`)
      .set(ctx.h)
      .send({ attentionAlertMinutes: 30 })
      .expect(422);
    const r = await http()
      .patch(`${O}/settings`)
      .set(ctx.h)
      .send({ acceptanceTimeoutMinutes: 45, attentionAlertMinutes: 10 })
      .expect(200);
    expect(r.body).toMatchObject({
      acceptanceTimeoutMinutes: 45,
      attentionAlertMinutes: 10,
    });
    const after = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(after.expiresAt).toEqual(before.expiresAt);
  });
});
