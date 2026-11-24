/* eslint-disable @typescript-eslint/no-unsafe-return --
   Test de integración: lee cuerpos HTTP sin tipar (supertest). */
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  Logger,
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
import { randomBytes, randomUUID } from 'crypto';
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
import {
  COMMERCE_MAILER,
  commerceMailerFromEnv,
  SimulatedMailer,
} from '../notifications/commerce-mailer';
import { CommerceIntegrityService } from '../notifications/commerce-integrity.service';
import { OrderNotificationsSender } from '../notifications/order-notifications.sender';
import { OrderOutboxProcessor } from '../notifications/order-outbox.processor';
import { LocalObjectStorage } from '../storage/local-object-storage';
import { OBJECT_STORAGE } from '../storage/object-storage';
import { StorefrontCheckoutService } from '../storefront/checkout.service';
import { StorefrontModule } from '../storefront/storefront.module';
import {
  BUSINESS_FIELDS,
  type StoreWithBusiness,
} from '../storefront/storefront.service';
import { EmailService } from '../../../jobs/email.service';
import { OrderLifecycleService } from './order-lifecycle.service';
import { OrderPaymentsService } from './order-payments.service';
import { OrderPlacementService } from './order-placement.service';
import type { PlaceOrderDto } from './orders.dto';
import { OrdersModule } from './orders.module';
import {
  ONLINE_PAYMENT_PROVIDER,
  SimulatedPaymentProvider,
} from './payment-provider';
import { PaymentReconcilerService } from './payment-reconciler.service';
import { trackingToken } from './tracking-token';

/**
 * C3.5 — Resiliencia de Commerce contra Postgres real: delivery con "listo
 * para salir", orden de los avisos, fallas seguras, conciliación de pagos
 * simulados, falla a mitad de transacción, contrato de fidelización,
 * pedidos con problemas, seguridad y mantenimiento.
 */
jest.setTimeout(180_000);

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
      isPlatformAdmin: req.headers['x-test-admin'] === '1',
    };
    return true;
  }
}

const noGeocoder: GeocoderProvider = {
  name: 'geoapify',
  search: () => Promise.resolve([]),
};
const POCITOS = { lat: -34.9105, lng: -56.1505 };
const ALWAYS_OPEN = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [
    d,
    [{ open: '00:00', close: '24:00' }],
  ]),
);
type Body = Record<string, any>;
const key = () => randomBytes(16).toString('hex');
let phoneN = 0;
const later = (ms: number) => new Date(Date.now() + ms);

describe('Flikker Commerce — resiliencia (C3.5, integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let placement: OrderPlacementService;
  let checkout: StorefrontCheckoutService;
  let outbox: OrderOutboxProcessor;
  let sender: OrderNotificationsSender;
  let lifecycle: OrderLifecycleService;
  let payments: OrderPaymentsService;
  let reconciler: PaymentReconcilerService;
  let integrity: CommerceIntegrityService;
  const mailer = new SimulatedMailer();
  const provider = new SimulatedPaymentProvider({ NODE_ENV: 'test' });
  let dir: string;
  const s = makeTestSuffix();
  const users: string[] = [];
  const businesses: string[] = [];
  const http = () => request(app.getHttpServer());
  const O = '/commerce/orders';
  const PUB = '/public/stores';
  const ENV = { ...process.env };

  interface Ctx {
    biz: string;
    owner: string;
    storeId: string;
    subdomain: string;
    h: Record<string, string>;
  }

  async function store(label: string): Promise<Ctx> {
    const b = await createTestBusiness(prisma, `${s}-${label}`);
    await prisma.business.update({
      where: { id: b.id },
      data: { experienceVersion: ExperienceVersion.CHECKIN_V2 },
    });
    businesses.push(b.id);
    const u = await createTestUser(prisma, `${s}-${label}-o`);
    users.push(u.id);
    await createTestMembership(prisma, u.id, b.id, MembershipRole.OWNER);
    const h = { 'x-test-user-id': u.id, 'x-business-id': b.id };
    await http().post('/commerce/enable').set(h).expect(200);
    const subdomain = `r${s
      .replace(/[^a-z0-9]/gi, '')
      .toLowerCase()
      .slice(-8)}${label}`.slice(0, 30);
    const row = await prisma.commerceStore.update({
      where: { businessId: b.id },
      data: {
        subdomain,
        status: 'ACTIVE',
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
          pickup: ['CASH_ON_PICKUP', 'MERCADO_PAGO'],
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
      },
    });
    return { biz: b.id, owner: u.id, storeId: row.id, subdomain, h };
  }

  let slugN = 0;
  const product = (
    ctx: Ctx,
    data: Partial<Prisma.CommerceProductUncheckedCreateInput> = {},
  ) =>
    prisma.commerceProduct.create({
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
  const storeRow = (ctx: Ctx): Promise<StoreWithBusiness> =>
    prisma.commerceStore.findUniqueOrThrow({
      where: { id: ctx.storeId },
      include: { business: { select: BUSINESS_FIELDS } },
    });

  function body(
    lines: Body[],
    opts: { delivery?: boolean; online?: boolean; email?: string | null } = {},
  ): Body {
    return {
      lines: lines.map((l, i) => ({ key: String(i), ...l })),
      buyer: {
        name: 'Ana Pérez',
        orderedFor: 'SELF',
        phone: `0${93000000 + Math.floor(Math.random() * 900000) + phoneN++}`,
        ...(opts.email === null
          ? {}
          : { email: opts.email ?? 'ana@ejemplo.com' }),
      },
      fulfillment: opts.delivery ? 'DELIVERY' : 'PICKUP',
      paymentMethod: opts.online
        ? 'MERCADO_PAGO'
        : opts.delivery
          ? 'CASH_ON_DELIVERY'
          : 'CASH_ON_PICKUP',
      ...(opts.delivery
        ? {
            delivery: {
              ...POCITOS,
              confirmed: true,
              addressText: 'Benito Blanco 1000',
            },
          }
        : {}),
    };
  }
  async function place(
    ctx: Ctx,
    b: Body,
    k = key(),
    mode: 'public' | 'preview' = 'public',
  ) {
    const row = await storeRow(ctx);
    const q = await checkout.quote(row, b as PlaceOrderDto, mode);
    return placement.place(
      row,
      { ...b, acceptedQuoteHash: q.quoteHash } as PlaceOrderDto,
      k,
      mode,
    );
  }
  const act = (ctx: Ctx, id: string, b: Body) =>
    http().post(`${O}/${id}/actions`).set(ctx.h).send(b);
  const versionOf = async (id: string) =>
    (await prisma.commerceOrder.findUniqueOrThrow({ where: { id } })).version;
  const step = async (ctx: Ctx, id: string, action: string) =>
    act(ctx, id, { action, version: await versionOf(id) }).expect(200);
  const drain = async (now = new Date()) => {
    for (let i = 0; i < 10; i++) {
      const a = await outbox.processOnce('w-1', 100, now);
      const b = await sender.sendOnce('w-1', 100, now);
      if (!a.claimed && !b.claimed) break;
    }
  };
  const stockOf = async (id: string) =>
    (await prisma.commerceProduct.findUniqueOrThrow({ where: { id } }))
      .stockQuantity;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'flk-res-'));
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
      .overrideProvider(COMMERCE_MAILER)
      .useValue(mailer)
      .overrideProvider(ONLINE_PAYMENT_PROVIDER)
      .useValue(provider)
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
    outbox = moduleRef.get(OrderOutboxProcessor);
    sender = moduleRef.get(OrderNotificationsSender);
    // Las suites de integración comparten base y corren en paralelo: cada una
    // procesa solo los eventos de SUS negocios (el worker real procesa todos).
    const processOnce = outbox.processOnce.bind(outbox);
    outbox.processOnce = (w, l, n) =>
      processOnce(w, l, n ?? new Date(), businesses);
    const sendOnce = sender.sendOnce.bind(sender);
    sender.sendOnce = (w, l, n) => sendOnce(w, l, n ?? new Date(), businesses);
    lifecycle = moduleRef.get(OrderLifecycleService);
    payments = moduleRef.get(OrderPaymentsService);
    reconciler = moduleRef.get(PaymentReconcilerService);
    integrity = moduleRef.get(CommerceIntegrityService);
    // Rotar la clave de seguimiento re-hashea pedidos: solo los de ESTA suite
    // (las demás comparten la base, corren en paralelo y usan otra clave).
    const rehash = integrity.rehashTrackingTokens.bind(integrity);
    integrity.rehashTrackingTokens = (b) => rehash(b ?? 500, businesses);
  });

  afterEach(() => {
    process.env = { ...ENV };
    mailer.failNext = 0;
    mailer.failPermanently = false;
  });

  afterAll(async () => {
    // Ningún recorrido dejó estados contradictorios.
    for (const biz of businesses) {
      const check = await integrity.invariants(biz);
      expect([biz, check.violations]).toEqual([biz, {}]);
    }
    const where = { businessId: { in: businesses } };
    await prisma.commerceStoreAlert.deleteMany({ where });
    await prisma.commerceIdempotencyKey.deleteMany({ where });
    await prisma.commerceOrder.deleteMany({ where });
    await prisma.commerceProduct.deleteMany({ where });
    await prisma.commerceDeliveryZone.deleteMany({ where });
    await prisma.commerceStore.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.membership.deleteMany({ where });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // ── Delivery: "listo para salir" ───────────────────────────────────────

  it('delivery: en preparación → listo para salir → en camino → entregado, con su historial y su paso en el seguimiento', async () => {
    const ctx = await store('delivery');
    const p = await product(ctx, { price: '400.00' });
    const { order } = await place(
      ctx,
      body([{ productId: p.id, quantity: 1 }], { delivery: true }),
    );
    for (const a of ['ACCEPT', 'START_PREPARING', 'MARK_READY_FOR_DELIVERY'])
      await step(ctx, order.id, a);
    const ready = await http().get(`${O}/${order.id}`).set(ctx.h).expect(200);
    expect(ready.body).toMatchObject({
      status: 'READY_FOR_DELIVERY',
      statusLabel: 'Listo para salir',
      deliveryStatus: 'READY',
    });
    expect(ready.body.actions.map((a: Body) => a.action)).toEqual([
      'DISPATCH',
      'CANCEL',
    ]);
    const track = await http()
      .get(`${PUB}/${ctx.subdomain}/orders/${order.trackingToken}`)
      .expect(200);
    expect(track.body.status.title).toBe('Listo para salir');
    expect(track.body.steps.map((x: Body) => [x.label, x.state])).toEqual([
      ['Recibido', 'done'],
      ['Aceptado', 'done'],
      ['En preparación', 'done'],
      ['Listo', 'done'],
      ['En camino', 'current'],
      ['Entregado', 'todo'],
    ]);
    for (const a of ['DISPATCH', 'MARK_DELIVERED'])
      await step(ctx, order.id, a);
    await http()
      .post(`${O}/${order.id}/payment/cash`)
      .set(ctx.h)
      .send({})
      .expect(200);
    await step(ctx, order.id, 'COMPLETE');
    const events = await prisma.commerceOrderEvent.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(events.map((e) => e.type)).toEqual([
      'order_created',
      'order_accepted',
      'order_preparing',
      'order_ready_for_delivery',
      'order_out_for_delivery',
      'order_fulfilled',
      'payment_confirmed',
      'order_completed',
    ]);
    // "Listo para salir" no le manda un email al comprador (el "en camino" sí).
    await drain();
    const templates = (
      await prisma.commerceNotification.findMany({
        where: { orderId: order.id },
      })
    )
      .map((n) => n.template)
      .sort();
    expect(templates).toEqual([
      'ORDER_ACCEPTED',
      'ORDER_CONFIRMATION',
      'ORDER_OUT_FOR_DELIVERY',
    ]);
  });

  it('retiro y delivery no comparten pasos, y la base lo garantiza aunque el código fallara', async () => {
    const ctx = await store('pasos');
    const p = await product(ctx);
    const { order } = await place(
      ctx,
      body([{ productId: p.id, quantity: 1 }]),
    );
    await step(ctx, order.id, 'ACCEPT');
    await act(ctx, order.id, {
      action: 'MARK_READY_FOR_DELIVERY',
      version: await versionOf(order.id),
    }).expect(422);
    await expect(
      prisma.commerceOrder.update({
        where: { id: order.id },
        data: { status: 'READY_FOR_DELIVERY' },
      }),
    ).rejects.toThrow(/commerce_orders_status_fulfillment_check/);
    await expect(
      prisma.commerceOrder.update({
        where: { id: order.id },
        data: { status: 'COMPLETED' },
      }),
    ).rejects.toThrow(/commerce_orders_completed_paid_check/);
  });

  // ── Orden de los avisos ────────────────────────────────────────────────

  it('avisos en orden por pedido; un "aceptado" que llega tarde no sale después de "cancelado"', async () => {
    await drain(); // que la falla simulada le toque a ESTE pedido y no a restos de otros tests
    const ctx = await store('orden');
    const p = await product(ctx);
    const { order } = await place(
      ctx,
      body([{ productId: p.id, quantity: 1 }]),
    );
    await step(ctx, order.id, 'ACCEPT');
    await act(ctx, order.id, {
      action: 'CANCEL',
      version: await versionOf(order.id),
      reason: 'OTHER',
    }).expect(200);
    const t0 = new Date();
    await outbox.processOnce('w-1', 100, t0);
    const notes = await prisma.commerceNotification.findMany({
      where: { orderId: order.id },
      orderBy: { eventSeq: 'asc' },
    });
    expect(notes.map((n) => n.template)).toEqual([
      'ORDER_CONFIRMATION',
      'ORDER_ACCEPTED',
      'ORDER_CANCELLED',
    ]);
    expect(
      notes.every((n, i) => i === 0 || n.eventSeq! > notes[i - 1].eventSeq!),
    ).toBe(true);

    // La confirmación falla una vez: nada posterior de ESTE pedido sale antes que ella.
    mailer.failNext = 1;
    await Promise.all([1, 2, 3].map((n) => sender.sendOnce(`w-${n}`, 100, t0)));
    let rows = await prisma.commerceNotification.findMany({
      where: { orderId: order.id },
      orderBy: { eventSeq: 'asc' },
    });
    expect(rows.map((n) => n.status)).toEqual(['FAILED', 'PENDING', 'PENDING']);
    // Reintento: sale la confirmación; "aceptado" queda obsoleto; sale "cancelado".
    for (let i = 0; i < 3; i++)
      await sender.sendOnce('w-1', 100, new Date(t0.getTime() + 60_000));
    rows = await prisma.commerceNotification.findMany({
      where: { orderId: order.id },
      orderBy: { eventSeq: 'asc' },
    });
    expect(rows.map((n) => [n.template, n.status, n.skipReason])).toEqual([
      ['ORDER_CONFIRMATION', 'SENT', null],
      ['ORDER_ACCEPTED', 'SKIPPED', 'SUPERSEDED'],
      ['ORDER_CANCELLED', 'SENT', null],
    ]);
    const sent = mailer.inbox.filter((m) =>
      rows.some((r) => r.id === m.idempotencyKey),
    );
    expect(sent.map((m) => m.subject)).toEqual([
      `Recibimos tu pedido #${order.number} en Tienda orden`,
      `Tu pedido #${order.number} fue cancelado`,
    ]);
    expect(
      (await integrity.invariants(ctx.biz)).violations
        .DUPLICATE_SENT_NOTIFICATION,
    ).toBeUndefined();
  });

  // ── Fallas seguras ─────────────────────────────────────────────────────

  it('sin clave de seguimiento en producción: la API sigue, los pedidos se crean sin enlace y el seguimiento dice "no disponible"', async () => {
    const ctx = await store('sinclave');
    const p = await product(ctx);
    const before = await place(ctx, body([{ productId: p.id, quantity: 1 }]));
    process.env.NODE_ENV = 'production';
    delete process.env.COMMERCE_TRACKING_SECRET;
    const { order } = await place(
      ctx,
      body([{ productId: p.id, quantity: 1 }]),
    );
    expect(order.trackingToken).toBeNull();
    expect(
      (
        await prisma.commerceOrder.findUniqueOrThrow({
          where: { id: order.id },
        })
      ).trackingTokenHash,
    ).toBeNull();
    const res = await http()
      .get(`${PUB}/${ctx.subdomain}/orders/${before.order.trackingToken}`)
      .expect(503);
    expect(res.body.code).toBe('TRACKING_UNAVAILABLE');
    await outbox.processOnce('w-1', 100);
    await sender.sendOnce('w-1', 100);
    const notes = await prisma.commerceNotification.findMany({
      where: { orderId: order.id },
    });
    expect(notes.map((n) => [n.status, n.skipReason])).toEqual([
      ['SKIPPED', 'TRACKING_UNAVAILABLE'],
    ]);
    // El panel sigue funcionando.
    await http().get(`${O}?view=new`).set(ctx.h).expect(200);
  });

  it('rotar la clave: los enlaces viejos dejan de valer y el rehash los recalcula (auditado)', async () => {
    const ctx = await store('rotar');
    const p = await product(ctx);
    const { order } = await place(
      ctx,
      body([{ productId: p.id, quantity: 1 }]),
    );
    process.env.COMMERCE_TRACKING_SECRET = 'n'.repeat(40);
    const fresh = trackingToken(order.id, 1);
    expect(fresh).not.toBe(order.trackingToken);
    await http()
      .get(`${PUB}/${ctx.subdomain}/orders/${order.trackingToken}`)
      .expect(404);
    await http().get(`${PUB}/${ctx.subdomain}/orders/${fresh}`).expect(404);
    const admin = { ...ctx.h, 'x-test-admin': '1' };
    await http()
      .post('/platform/commerce/tracking/rehash')
      .set(ctx.h)
      .expect(403);
    const r = await http()
      .post('/platform/commerce/tracking/rehash')
      .set(admin)
      .expect(200);
    expect(r.body.orders).toBeGreaterThanOrEqual(1);
    await http().get(`${PUB}/${ctx.subdomain}/orders/${fresh}`).expect(200);
    await http()
      .get(`${PUB}/${ctx.subdomain}/orders/${order.trackingToken}`)
      .expect(404);
    expect(
      await prisma.auditLog.count({
        where: {
          businessId: ctx.biz,
          action: 'COMMERCE_TRACKING_LINKS_REHASHED',
        },
      }),
    ).toBe(1);
    // Volver a la clave anterior para el resto de la suite.
    delete process.env.COMMERCE_TRACKING_SECRET;
    await integrity.rehashTrackingTokens();
  });

  it('seguimiento después de despublicar o apagar Commerce: funciona y acepta solicitudes; negocio suspendido: solo lectura', async () => {
    const ctx = await store('despublicada');
    const p = await product(ctx);
    const { order } = await place(
      ctx,
      body([{ productId: p.id, quantity: 1 }]),
    );
    await step(ctx, order.id, 'ACCEPT');
    const url = `${PUB}/${ctx.subdomain}/orders/${order.trackingToken}`;
    for (const status of [
      'CONFIGURED_UNPUBLISHED',
      'PAUSED',
      'DISABLED',
    ] as const) {
      await prisma.commerceStore.update({
        where: { id: ctx.storeId },
        data: { status },
      });
      const v = await http().get(url).expect(200);
      expect([
        status,
        v.body.readOnly,
        v.body.actions.requestCancellation,
      ]).toEqual([status, false, true]);
    }
    // Una tienda despublicada no recibe pedidos nuevos.
    await expect(
      place(ctx, body([{ productId: p.id, quantity: 1 }])),
    ).rejects.toMatchObject({ status: 404 });
    await http()
      .post(`${url}/requests`)
      .send({ type: 'CANCELLATION' })
      .expect(201);

    await prisma.business.update({
      where: { id: ctx.biz },
      data: { status: 'SUSPENDED' },
    });
    const ro = await http().get(url).expect(200);
    expect(ro.body).toMatchObject({
      readOnly: true,
      actions: { cancel: false, requestCancellation: false, withdraw: false },
    });
    expect(ro.body.store.phone).toBe('+59829001234');
    const denied = await http()
      .post(`${url}/requests`)
      .send({ type: 'WITHDRAWAL' })
      .expect(409);
    expect(denied.body.code).toBe('STORE_UNAVAILABLE');
    await prisma.business.update({
      where: { id: ctx.biz },
      data: { status: 'ACTIVE' },
    });
    await http()
      .get(`${PUB}/no-existe-${s.slice(0, 4)}/orders/${order.trackingToken}`)
      .expect(404);
  });

  // ── Conciliación de pagos (proveedor simulado) ─────────────────────────

  async function onlineOrder(ctx: Ctx, productId: string) {
    const { order } = await place(
      ctx,
      body([{ productId, quantity: 1 }], { online: true }),
    );
    const created = await reconciler.startOnlinePayment(order.id);
    return { order, pid: created.providerPaymentId };
  }

  it('pago en proceso: se consulta recién después de un rato; si el proveedor lo aprueba, se aplica una vez', async () => {
    const ctx = await store('conciliar');
    const p = await product(ctx);
    const { order, pid } = await onlineOrder(ctx, p.id);
    expect((await reconciler.reconcile(new Date())).checked).toBe(0); // todavía no
    const r1 = await reconciler.reconcile(later(3 * 60_000));
    expect(r1.outcomes).toEqual({ PROCESSING: 1 });
    expect(
      await prisma.commercePayment.findFirstOrThrow({
        where: { providerPaymentId: pid },
      }),
    ).toMatchObject({ status: 'PROCESSING', checkAttempts: 1 });
    provider.setState(pid, { status: 'APPROVED' });
    const r2 = await reconciler.reconcile(later(10 * 60_000));
    expect(r2.outcomes).toEqual({ PAID: 1 });
    expect(
      await prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } }),
    ).toMatchObject({ status: 'PENDING_ACCEPTANCE', paymentStatus: 'PAID' });
    expect((await reconciler.reconcile(later(60 * 60_000))).checked).toBe(0); // resuelto: no se vuelve a consultar
    expect(
      await prisma.commerceOrderEvent.count({
        where: { orderId: order.id, type: 'payment_confirmed' },
      }),
    ).toBe(1);
  });

  it('avisos del proveedor: repetidos no hacen nada; el contenido nunca se cree (se consulta)', async () => {
    const ctx = await store('avisos');
    const p = await product(ctx);
    const { order, pid } = await onlineOrder(ctx, p.id);
    provider.setState(pid, { status: 'APPROVED' });
    const notice = {
      eventId: `evt-${key()}`,
      providerPaymentId: pid,
      rawBody: '{"status":"approved","amount":"1"}',
    };
    expect(await reconciler.handleNotice(notice)).toBe('PAID');
    expect(await reconciler.handleNotice(notice)).toBe('DUPLICATE_NOTICE');
    expect(
      await reconciler.handleNotice({ ...notice, eventId: `evt-${key()}` }),
    ).toBe('DUPLICATE');
    // El cuerpo decía monto 1; se aplicó el del proveedor (el total real).
    expect(
      (
        await prisma.commercePayment.findFirstOrThrow({
          where: { providerPaymentId: pid },
        })
      ).amount.toFixed(2),
    ).toBe('120.00');
    expect(
      await prisma.commercePaymentEvent.count({
        where: { providerPaymentId: pid },
      }),
    ).toBe(2);
    expect(
      (
        await prisma.commerceOrder.findUniqueOrThrow({
          where: { id: order.id },
        })
      ).paymentStatus,
    ).toBe('PAID');
  });

  it('aviso tardío: un pago aprobado después de vencer nunca reactiva el pedido', async () => {
    const ctx = await store('tardio');
    const p = await product(ctx, { trackStock: true, stockQuantity: 2 });
    const { order, pid } = await onlineOrder(ctx, p.id);
    expect(await lifecycle.expireOne(order.id, later(16 * 60_000))).toBe(true);
    expect(await stockOf(p.id)).toBe(2);
    provider.setState(pid, { status: 'APPROVED' });
    expect(
      await reconciler.handleNotice({
        eventId: `evt-${key()}`,
        providerPaymentId: pid,
        rawBody: '{}',
      }),
    ).toBe('PAID_AFTER_CLOSE');
    expect(
      await prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } }),
    ).toMatchObject({
      status: 'EXPIRED',
      paymentStatus: 'REFUND_PENDING',
      needsAttention: 'PAID_AFTER_CLOSE',
    });
    expect(await stockOf(p.id)).toBe(2);
    // Devolución registrada a mano.
    await http()
      .post(`${O}/${order.id}/payment/refunded`)
      .set(ctx.h)
      .send({ version: await versionOf(order.id) })
      .expect(200);
    expect(
      (
        await prisma.commerceOrder.findUniqueOrThrow({
          where: { id: order.id },
        })
      ).paymentStatus,
    ).toBe('REFUNDED');
  });

  it('proveedor caído al recibir el aviso: queda pendiente y se procesa después (también tras un reinicio)', async () => {
    const ctx = await store('caido');
    const p = await product(ctx);
    const { order, pid } = await onlineOrder(ctx, p.id);
    provider.setState(pid, { status: 'APPROVED' });
    provider.failNext(pid, 1);
    const eventId = `evt-${key()}`;
    expect(
      await reconciler.handleNotice({
        eventId,
        providerPaymentId: pid,
        rawBody: '{}',
      }),
    ).toBe('PROVIDER_UNAVAILABLE');
    expect(
      (
        await prisma.commercePaymentEvent.findFirstOrThrow({
          where: { providerEventId: eventId },
        })
      ).processedAt,
    ).toBeNull();
    // "Reinicio": una instancia nueva del conciliador, sin memoria, lo retoma desde la base.
    const fresh = new PaymentReconcilerService(prisma, payments, provider);
    await fresh.reconcile(later(5 * 60_000));
    expect(
      (
        await prisma.commerceOrder.findUniqueOrThrow({
          where: { id: order.id },
        })
      ).paymentStatus,
    ).toBe('PAID');
    expect(
      (
        await prisma.commercePaymentEvent.findFirstOrThrow({
          where: { providerEventId: eventId },
        })
      ).processedAt,
    ).not.toBeNull();
  });

  it('pago rechazado: el pedido vence normalmente; respuesta ambigua: no avanza y queda para revisión una sola vez', async () => {
    const ctx = await store('ambiguo');
    const p = await product(ctx);
    const rejected = await onlineOrder(ctx, p.id);
    provider.setState(rejected.pid, { status: 'REJECTED' });
    expect(await reconciler.check(rejected.pid)).toBe('FAILED');
    expect(
      await lifecycle.expireOne(rejected.order.id, later(16 * 60_000)),
    ).toBe(true);

    const unknown = await onlineOrder(ctx, p.id);
    provider.setState(unknown.pid, { status: 'UNKNOWN' });
    expect(await reconciler.check(unknown.pid)).toBe('UNKNOWN');
    expect(await reconciler.check(unknown.pid)).toBe('UNKNOWN');
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: unknown.order.id },
    });
    expect(row).toMatchObject({
      status: 'PENDING_PAYMENT',
      paymentStatus: 'PENDING',
      needsAttention: 'PAYMENT_UNKNOWN',
    });
    expect(
      await prisma.commerceOrderEvent.count({
        where: { orderId: unknown.order.id, type: 'order_attention_required' },
      }),
    ).toBe(1);

    const other = await onlineOrder(ctx, p.id);
    provider.setState(other.pid, {
      status: 'APPROVED',
      externalReference: randomUUID(),
    }); // otro pedido
    expect(await reconciler.check(other.pid)).toBe('UNKNOWN');
    expect(
      (
        await prisma.commerceOrder.findUniqueOrThrow({
          where: { id: other.order.id },
        })
      ).paymentStatus,
    ).toBe('PENDING');
  });

  // ── Integridad de pedidos y stock ──────────────────────────────────────

  it('falla a mitad de la transacción: no queda pedido, ni stock descontado, ni reserva, ni clave', async () => {
    const ctx = await store('falla');
    const p = await product(ctx, { trackStock: true, stockQuantity: 3 });
    const k = key();
    const b = body([{ productId: p.id, quantity: 2 }]);
    const fn = `flk_fail_${randomBytes(4).toString('hex')}`;
    // Simula una falla después de descontar stock y crear el pedido (al escribir el outbox).
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION ${fn}() RETURNS trigger AS $$ BEGIN IF NEW.business_id = '${ctx.biz}' THEN RAISE EXCEPTION 'falla simulada'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER ${fn} BEFORE INSERT ON commerce_order_outbox FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
    );
    try {
      await expect(place(ctx, b, k)).rejects.toThrow(/falla simulada/);
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER ${fn} ON commerce_order_outbox`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION ${fn}()`);
    }
    expect(
      await prisma.commerceOrder.count({ where: { storeId: ctx.storeId } }),
    ).toBe(0);
    expect(
      await prisma.commerceStockReservation.count({
        where: { storeId: ctx.storeId },
      }),
    ).toBe(0);
    expect(
      await prisma.commerceIdempotencyKey.count({ where: { key: k } }),
    ).toBe(0);
    expect(await stockOf(p.id)).toBe(3);
    // Reintentar con la misma clave (lo que hace el navegador) ahora funciona.
    const ok = await place(ctx, b, k);
    expect(ok.replayed).toBe(false);
    expect(await stockOf(p.id)).toBe(1);
  });

  it('dos compradores sobre la última unidad de una variante, a la vez', async () => {
    const ctx = await store('variante');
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
        stockQuantity: 1,
      },
    });
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        place(ctx, body([{ productId: p.id, variantId: v.id, quantity: 1 }])),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      (results.find((r) => r.status === 'rejected') as PromiseRejectedResult)
        .reason.response.code,
    ).toBe('OUT_OF_STOCK');
    expect(
      (
        await prisma.commerceProductVariant.findUniqueOrThrow({
          where: { id: v.id },
        })
      ).stockQuantity,
    ).toBe(0);
  });

  it('un pedido aceptado nunca vence por falta de respuesta, aunque pase mucho tiempo', async () => {
    const ctx = await store('aceptado');
    const p = await product(ctx, { trackStock: true, stockQuantity: 2 });
    const { order } = await place(
      ctx,
      body([{ productId: p.id, quantity: 1 }]),
    );
    await step(ctx, order.id, 'ACCEPT');
    const r = await lifecycle.sweep({
      storeId: ctx.storeId,
      now: later(7 * 86_400_000),
    });
    expect(r.expired).toBe(0);
    expect(
      (
        await prisma.commerceOrder.findUniqueOrThrow({
          where: { id: order.id },
        })
      ).status,
    ).toBe('ACCEPTED');
    expect(await stockOf(p.id)).toBe(1);
  });

  it('los pedidos de demostración nunca tocan stock real, aunque la tienda esté publicada', async () => {
    const ctx = await store('demo');
    const p = await product(ctx, { trackStock: true, stockQuantity: 1 });
    for (let i = 0; i < 3; i++)
      await place(
        ctx,
        body([{ productId: p.id, quantity: 1 }]),
        key(),
        'preview',
      );
    expect(await stockOf(p.id)).toBe(1);
    expect(
      await prisma.commerceStockReservation.count({
        where: { storeId: ctx.storeId },
      }),
    ).toBe(0);
    await place(ctx, body([{ productId: p.id, quantity: 1 }]));
    expect(await stockOf(p.id)).toBe(0);
  });

  // ── Fidelización: consumidor simulado ──────────────────────────────────

  /**
   * Consumidor de ejemplo de Flikker Pass (NO acredita nada real): lee el
   * outbox y aplica el contrato. Acredita una vez por pedido (domain_events),
   * revierte una vez, y no suma si ese día ya hubo una visita presencial.
   */
  async function loyaltyConsumer(
    businessId: string,
    ledger: { credits: string[]; reversals: string[] },
  ) {
    const events = await prisma.commerceOrderOutbox.findMany({
      where: {
        businessId,
        type: { in: ['order_completed', 'refund_required'] },
      },
      orderBy: { seq: 'asc' },
    });
    for (const e of events) {
      const p = e.payload as {
        orderId: string;
        customerId: string | null;
        loyalty?: {
          eligible: boolean;
          claimKey: string;
          reversalKey: string;
          localDay: string | null;
        };
      };
      if (!p.loyalty) continue;
      const claim = async (eventType: string) => {
        try {
          await prisma.domainEvent.create({
            data: { eventType, entityId: p.orderId },
          });
          return true;
        } catch {
          return false; // ya acreditado/revertido: idempotente
        }
      };
      if (e.type === 'order_completed') {
        if (!p.loyalty.eligible || !p.customerId) continue;
        const sameDayVisit = await prisma.visit.count({
          where: {
            businessId,
            customerId: p.customerId,
            visitDayKey: p.loyalty.localDay ?? '',
          },
        });
        if (sameDayVisit > 0) continue; // ya sumó en el local ese día
        if (await claim('commerce_order_reward'))
          ledger.credits.push(p.orderId);
      } else if (
        ledger.credits.includes(p.orderId) &&
        (await claim('commerce_order_reward_reversal'))
      ) {
        ledger.reversals.push(p.orderId);
      }
    }
  }

  it('fidelización: acredita una vez, nunca a invitados ni pruebas, revierte una vez y no duplica con una visita del mismo día', async () => {
    const ctx = await store('fidelidad');
    const p = await product(ctx);
    const customer = await prisma.customer.create({
      data: {
        id: randomUUID(),
        businessId: ctx.biz,
        name: 'Ana',
        phoneE164: `+5989${Date.now().toString().slice(-7)}`,
      },
    });
    const complete = async (
      link: boolean,
      mode: 'public' | 'preview' = 'public',
    ) => {
      const { order } = await place(
        ctx,
        body([{ productId: p.id, quantity: 1 }]),
        key(),
        mode,
      );
      if (link)
        await prisma.commerceOrder.update({
          where: { id: order.id },
          data: { customerId: customer.id },
        }); // vinculación verificada (futura, D4)
      for (const a of ['ACCEPT', 'MARK_READY', 'MARK_PICKED_UP'])
        await step(ctx, order.id, a);
      await http()
        .post(`${O}/${order.id}/payment/cash`)
        .set(ctx.h)
        .send({})
        .expect(200);
      await step(ctx, order.id, 'COMPLETE');
      return order;
    };
    const linked = await complete(true);
    const guest = await complete(false);
    const demo = await complete(true, 'preview');
    const payload = (
      await prisma.commerceOrderOutbox.findFirstOrThrow({
        where: { orderId: linked.id, type: 'order_completed' },
      })
    ).payload as Body;
    expect(payload).toMatchObject({
      businessId: ctx.biz,
      customerId: customer.id,
      paymentStatus: 'PAID',
      total: '120.00',
      loyalty: {
        eligible: true,
        claimKey: `commerce_order_reward:${linked.id}`,
        localDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      },
    });
    const ledger = { credits: [] as string[], reversals: [] as string[] };
    await loyaltyConsumer(ctx.biz, ledger);
    await loyaltyConsumer(ctx.biz, ledger); // procesar dos veces no acredita dos veces
    expect(ledger.credits).toEqual([linked.id]);
    expect(ledger.credits).not.toContain(guest.id);
    expect(ledger.credits).not.toContain(demo.id);
    expect(
      await prisma.domainEvent.count({
        where: { eventType: 'commerce_order_reward', entityId: linked.id },
      }),
    ).toBe(1);

    // Devolución aceptada (arrepentimiento) → reversión, una vez.
    const req = await http()
      .post(`${PUB}/${ctx.subdomain}/orders/${linked.trackingToken}/requests`)
      .send({ type: 'WITHDRAWAL' })
      .expect(201);
    const detail = await http().get(`${O}/${linked.id}`).set(ctx.h).expect(200);
    await http()
      .post(`${O}/${linked.id}/requests/${detail.body.requests[0].id}/decision`)
      .set(ctx.h)
      .send({ decision: 'ACCEPT', version: await versionOf(linked.id) })
      .expect(200);
    expect(req.body.receipt.type).toBe('WITHDRAWAL');
    await loyaltyConsumer(ctx.biz, ledger);
    await loyaltyConsumer(ctx.biz, ledger);
    expect(ledger.reversals).toEqual([linked.id]);

    // Mismo cliente con visita presencial ese día: el pedido no suma de nuevo.
    const sameDay = await complete(true);
    const day = (
      (
        await prisma.commerceOrderOutbox.findFirstOrThrow({
          where: { orderId: sameDay.id, type: 'order_completed' },
        })
      ).payload as Body
    ).loyalty.localDay;
    await prisma.visit.create({
      data: {
        businessId: ctx.biz,
        customerId: customer.id,
        occurredAt: new Date(),
        visitDayKey: day,
        verificationType: 'manual',
      },
    });
    await loyaltyConsumer(ctx.biz, ledger);
    expect(ledger.credits).not.toContain(sameDay.id);
    await prisma.domainEvent.deleteMany({
      where: { entityId: { in: [linked.id, sameDay.id] } },
    });
    await prisma.visit.deleteMany({ where: { businessId: ctx.biz } });
    await prisma.commerceOrder.updateMany({
      where: { businessId: ctx.biz },
      data: { customerId: null },
    });
    await prisma.customer.delete({ where: { id: customer.id } });
  });

  // ── Pedidos con problemas ──────────────────────────────────────────────

  it('pedidos con problemas: los detecta y las reparaciones son explícitas, auditadas, idempotentes y por el motor', async () => {
    const ctx = await store('problemas');
    const p = await product(ctx);
    const admin = { ...ctx.h, 'x-test-admin': '1' };
    // Aviso agotado.
    const a = await place(ctx, body([{ productId: p.id, quantity: 1 }]));
    await outbox.processOnce('w-1', 100);
    mailer.failPermanently = true;
    await sender.sendOnce('w-1', 100);
    mailer.failPermanently = false;
    const dead = await prisma.commerceNotification.findFirstOrThrow({
      where: { orderId: a.order.id, status: 'DEAD' },
    });
    // Devolución pendiente y solicitud vieja sin gestionar.
    const b = await place(ctx, body([{ productId: p.id, quantity: 1 }]));
    await http()
      .post(`${O}/${b.order.id}/payment/cash`)
      .set(ctx.h)
      .send({})
      .expect(200);
    await http()
      .post(`${PUB}/${ctx.subdomain}/orders/${b.order.trackingToken}/cancel`)
      .expect(200);
    const c = await place(ctx, body([{ productId: p.id, quantity: 1 }]));
    await step(ctx, c.order.id, 'ACCEPT');
    await http()
      .post(`${PUB}/${ctx.subdomain}/orders/${c.order.trackingToken}/requests`)
      .send({ type: 'CANCELLATION' })
      .expect(201);
    await prisma.commerceOrderRequest.updateMany({
      where: { orderId: c.order.id },
      data: { createdAt: later(-30 * 3600_000) },
    });
    // Pago online demorado.
    const d = await onlineOrder(ctx, p.id);
    await prisma.commercePayment.updateMany({
      where: { providerPaymentId: d.pid },
      data: { createdAt: later(-60 * 60_000) },
    });

    await http().get('/platform/commerce/problems').set(ctx.h).expect(403);
    const res = await http()
      .get('/platform/commerce/problems')
      .set(admin)
      .expect(200);
    const group = (k: string) =>
      (res.body.groups as Body[])
        .find((g) => g.key === k)!
        .items.map((i: Body) => i.orderId);
    expect(group('NOTIFICATIONS_DEAD')).toContain(a.order.id);
    expect(group('REFUNDS_PENDING')).toContain(b.order.id);
    expect(group('REQUESTS_OPEN')).toContain(c.order.id);
    expect(group('PAYMENTS_PROCESSING')).toContain(d.order.id);
    expect(JSON.stringify(res.body)).not.toContain('Ana');

    // Reintentar el aviso: una vez (la segunda no hace nada) y auditado.
    expect(
      (
        await http()
          .post(`/platform/commerce/notifications/${dead.id}/retry`)
          .set(admin)
          .expect(200)
      ).body.retried,
    ).toBe(true);
    expect(
      (
        await http()
          .post(`/platform/commerce/notifications/${dead.id}/retry`)
          .set(admin)
          .expect(200)
      ).body.retried,
    ).toBe(false);
    await sender.sendOnce('w-1', 100);
    expect(
      (
        await prisma.commerceNotification.findUniqueOrThrow({
          where: { id: dead.id },
        })
      ).status,
    ).toBe('SENT');
    // Conciliar un pago: lo decide el proveedor, no el administrador.
    provider.setState(d.pid, { status: 'APPROVED' });
    const rec = await http()
      .post(`/platform/commerce/payments/${d.pid}/reconcile`)
      .set(admin)
      .expect(200);
    expect(rec.body.outcome).toBe('PAID');
    await http()
      .post(`/platform/commerce/stores/${ctx.storeId}/sweep`)
      .set(admin)
      .expect(200);
    const audits = (
      await prisma.auditLog.findMany({
        where: { businessId: ctx.biz, action: { startsWith: 'COMMERCE_' } },
      })
    ).map((x) => x.action);
    expect(audits).toEqual(
      expect.arrayContaining([
        'COMMERCE_NOTIFICATION_RETRIED',
        'COMMERCE_PAYMENT_RECONCILED',
        'COMMERCE_STORE_SWEPT',
      ]),
    );
    expect(
      audits.filter((x) => x === 'COMMERCE_NOTIFICATION_RETRIED'),
    ).toHaveLength(1);
  });

  // ── Seguridad ──────────────────────────────────────────────────────────

  it('seguridad: el comprador no cambia estados del comercio, no pide sobre pedidos ajenos y los tokens no van a logs', async () => {
    const a = await store('sega');
    const b = await store('segb');
    const p = await product(a);
    const logs: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map(
      (m) =>
        jest
          .spyOn(Logger.prototype, m)
          .mockImplementation((...args: unknown[]) => {
            logs.push(args.map(String).join(' '));
          }),
    );
    let token = '';
    try {
      const { order } = await place(
        a,
        body([{ productId: p.id, quantity: 1 }]),
      );
      token = order.trackingToken!;
      await http().get(`${PUB}/${a.subdomain}/orders/${token}`).expect(200);
      await drain();
      await reconciler.reconcile(later(10 * 60_000));
      // Acciones del comercio por rutas públicas: no existen.
      await http()
        .post(`${PUB}/${a.subdomain}/orders/${token}/actions`)
        .send({ action: 'ACCEPT', version: 0 })
        .expect(404);
      await http()
        .post(`${PUB}/${a.subdomain}/orders/${token}/payment/cash`)
        .send({})
        .expect(404);
      // Solicitud sobre un pedido de OTRA tienda con un token válido de esta: 404.
      await http()
        .post(`${PUB}/${b.subdomain}/orders/${token}/requests`)
        .send({ type: 'CANCELLATION' })
        .expect(404);
      // El otro comercio no ve el pedido en el panel.
      await http().get(`${O}/${order.id}`).set(b.h).expect(404);
    } finally {
      spies.forEach((x) => x.mockRestore());
    }
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(logs.join('\n')).not.toContain(token);
    expect(logs.join('\n')).not.toMatch(/ana@ejemplo\.com|\+5989/);
  });

  it('servicios simulados y apagados fallan de forma segura: sin emails ni cobros reales', () => {
    expect(commerceMailerFromEnv({}, new EmailService())).toBeInstanceOf(
      SimulatedMailer,
    );
    expect(
      commerceMailerFromEnv({ NODE_ENV: 'production' }, new EmailService()),
    ).toBeInstanceOf(SimulatedMailer);
    expect(
      () => new SimulatedPaymentProvider({ NODE_ENV: 'production' }),
    ).toThrow(/producción/);
  });

  // ── Mantenimiento ──────────────────────────────────────────────────────

  it('poda: borra outbox despachado viejo y claves de idempotencia viejas, conserva lo reciente', async () => {
    const ctx = await store('poda');
    const p = await product(ctx);
    const old = await place(ctx, body([{ productId: p.id, quantity: 1 }]));
    const recent = await place(ctx, body([{ productId: p.id, quantity: 1 }]));
    await drain();
    await prisma.commerceOrderOutbox.updateMany({
      where: { orderId: old.order.id },
      data: { dispatchedAt: later(-40 * 86_400_000) },
    });
    await prisma.commerceIdempotencyKey.updateMany({
      where: { orderId: old.order.id },
      data: { createdAt: later(-10 * 86_400_000) },
    });
    const r = await integrity.prune();
    expect(r.outbox).toBeGreaterThanOrEqual(1);
    expect(r.idempotencyKeys).toBeGreaterThanOrEqual(1);
    expect(
      await prisma.commerceOrderOutbox.count({
        where: { orderId: old.order.id },
      }),
    ).toBe(0);
    expect(
      await prisma.commerceOrderOutbox.count({
        where: { orderId: recent.order.id },
      }),
    ).toBeGreaterThan(0);
    // El historial del pedido no se toca.
    expect(
      await prisma.commerceOrderEvent.count({
        where: { orderId: old.order.id },
      }),
    ).toBeGreaterThan(0);
  });

  // ── Rendimiento (medición local, no benchmark) ─────────────────────────

  it('rendimiento local: colocación secuencial y concurrente, carrito grande, panel, outbox y planes de consulta', async () => {
    const ctx = await store('perf');
    const p = await product(ctx, { trackStock: true, stockQuantity: 10_000 });
    const pct = (xs: number[], q: number) =>
      [...xs].sort((a, b) => a - b)[
        Math.min(xs.length - 1, Math.floor(q * xs.length))
      ];
    const timed = async <T>(fn: () => Promise<T>) => {
      const t = performance.now();
      await fn();
      return performance.now() - t;
    };
    const perf: Record<string, unknown> = {};

    const seq: number[] = [];
    for (let i = 0; i < 30; i++)
      seq.push(
        await timed(() => place(ctx, body([{ productId: p.id, quantity: 1 }]))),
      );
    perf.placeSequentialMs = {
      p50: Math.round(pct(seq, 0.5)),
      p95: Math.round(pct(seq, 0.95)),
    };

    let peakConnections = 0;
    const sampler = setInterval(() => {
      void prisma.$queryRaw<
        { n: bigint }[]
      >`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()`
        .then(
          ([r]) => (peakConnections = Math.max(peakConnections, Number(r.n))),
        )
        .catch(() => undefined);
    }, 20);
    const conc: number[] = [];
    const wall = await timed(() =>
      Promise.all(
        Array.from({ length: 20 }, () =>
          timed(() =>
            place(ctx, body([{ productId: p.id, quantity: 1 }])),
          ).then((ms) => conc.push(ms)),
        ),
      ),
    );
    clearInterval(sampler);
    perf.placeConcurrent20 = {
      wallMs: Math.round(wall),
      p95Ms: Math.round(pct(conc, 0.95)),
      peakDbConnections: peakConnections,
    };
    expect(await stockOf(p.id)).toBe(10_000 - 50);

    const many = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        product(ctx, { name: `Item ${i}`, price: '50.00' }),
      ),
    );
    perf.cart30LinesMs = Math.round(
      await timed(() =>
        place(ctx, body(many.map((m) => ({ productId: m.id, quantity: 2 })))),
      ),
    );

    const list: number[] = [];
    for (let i = 0; i < 10; i++)
      list.push(
        await timed(() => http().get(`${O}?view=new`).set(ctx.h).expect(200)),
      );
    perf.panelListMs = {
      p50: Math.round(pct(list, 0.5)),
      p95: Math.round(pct(list, 0.95)),
    };

    const pending = await prisma.commerceOrderOutbox.count({
      where: { businessId: ctx.biz, status: 'PENDING' },
    });
    const drainMs = await timed(() => drain());
    perf.outbox = {
      events: pending,
      drainMs: Math.round(drainMs),
      perEventMs: +(drainMs / Math.max(1, pending)).toFixed(1),
    };

    // ¿Hay un índice que sirva cada consulta caliente? (con seqscan apagado: en
    // una base chica Postgres elige seqscan aunque exista el índice).
    const plans: Record<string, string> = {};
    const queries: Record<string, string> = {
      panelList: `SELECT id FROM commerce_orders WHERE business_id = '${ctx.biz}' AND store_id = '${ctx.storeId}' AND status IN ('PENDING_ACCEPTANCE','PENDING_PAYMENT') ORDER BY placed_at DESC LIMIT 31`,
      outboxClaim: `SELECT id FROM commerce_order_outbox WHERE (status IN ('PENDING','FAILED') AND available_at <= now()) OR (status = 'PROCESSING' AND locked_until < now()) ORDER BY created_at LIMIT 50`,
      notificationClaim: `SELECT id FROM commerce_notifications WHERE (status IN ('PENDING','FAILED') AND next_attempt_at <= now()) OR (status = 'SENDING' AND locked_until < now()) ORDER BY created_at LIMIT 20`,
      reconcile: `SELECT id FROM commerce_payments WHERE status IN ('PENDING','PROCESSING') AND (next_check_at IS NULL OR next_check_at <= now()) LIMIT 50`,
      expirySweep: `SELECT id FROM commerce_orders WHERE store_id = '${ctx.storeId}' AND status IN ('PENDING_ACCEPTANCE','PENDING_PAYMENT') AND expires_at <= now()`,
    };
    for (const [name, sql] of Object.entries(queries)) {
      plans[name] = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
        const rows = await tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
          `EXPLAIN ${sql}`,
        );
        return rows.map((r) => r['QUERY PLAN']).join(' | ');
      });
    }
    perf.indexed = Object.fromEntries(
      Object.entries(plans).map(([k, v]) => [k, /Index|Bitmap/.test(v)]),
    );
    process.stdout.write(
      `\nPERF ${JSON.stringify(perf)}\nPLANS ${JSON.stringify(plans)}\n`,
    );

    // Cotas generosas: detectan regresiones groseras, no miden la máquina.
    expect(pct(seq, 0.95)).toBeLessThan(1500);
    expect(wall).toBeLessThan(15_000);
    expect(peakConnections).toBeLessThan(60);
    expect(
      Object.values(perf.indexed as Record<string, boolean>).every(Boolean),
    ).toBe(true);
  });
});
