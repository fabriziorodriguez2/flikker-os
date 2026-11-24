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
  CommerceZoneKind,
  ExperienceVersion,
  MembershipRole,
  Prisma,
} from '@prisma/client';
import { randomBytes } from 'crypto';
import { mkdtempSync, rmSync } from 'fs';
import { request as httpRequest } from 'http';
import type { AddressInfo } from 'net';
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
import { OrderPlacementService } from '../orders/order-placement.service';
import type { PlaceOrderDto } from '../orders/orders.dto';
import { OrdersModule } from '../orders/orders.module';
import { trackingToken } from '../orders/tracking-token';
import { OrderTrackingService } from '../orders/order-tracking.service';
import { COMMERCE_MAILER, SimulatedMailer } from './commerce-mailer';
import { CommerceOpsService } from './commerce-ops.service';
import { OrderAlertsService } from './order-alerts.service';
import { OrderNotificationsSender } from './order-notifications.sender';
import {
  OUTBOX_MAX_ATTEMPTS,
  OrderOutboxProcessor,
} from './order-outbox.processor';

/**
 * C3.4 — Avisos y seguimiento contra Postgres real: outbox → alertas y
 * emails (simulados), reintentos, concurrencia entre workers, seguimiento
 * por token, solicitudes del comprador y tiempo real del panel.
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
const ALWAYS_OPEN = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [
    d,
    [{ open: '00:00', close: '24:00' }],
  ]),
);
type Body = Record<string, any>;
const key = () => randomBytes(16).toString('hex');
let phoneN = 0;
const buyer = (email: string | null = 'ana@ejemplo.com') => ({
  name: 'Ana Pérez',
  orderedFor: 'SELF',
  phone: `0${92000000 + Math.floor(Math.random() * 900000) + phoneN++}`,
  ...(email ? { email } : {}),
});

describe('Flikker Commerce — avisos y seguimiento (C3.4, integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let placement: OrderPlacementService;
  let checkout: StorefrontCheckoutService;
  let outbox: OrderOutboxProcessor;
  let sender: OrderNotificationsSender;
  let alerts: OrderAlertsService;
  let ops: CommerceOpsService;
  let baseUrl: string;
  const mailer = new SimulatedMailer();
  let dir: string;
  const s = makeTestSuffix();
  const users: string[] = [];
  const businesses: string[] = [];
  const http = () => request(app.getHttpServer());
  const O = '/commerce/orders';
  const PUB = '/public/stores';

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
    const subdomain = `n${s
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
          pickup: ['CASH_ON_PICKUP'],
          delivery: ['CASH_ON_DELIVERY'],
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

  async function place(
    ctx: Ctx,
    productId: string,
    opts: {
      mode?: 'public' | 'preview';
      email?: string | null;
      fulfillment?: 'PICKUP' | 'DELIVERY';
    } = {},
  ) {
    const mode = opts.mode ?? 'public';
    const delivery = opts.fulfillment === 'DELIVERY';
    const body: Body = {
      lines: [{ key: '0', productId, quantity: 1 }],
      buyer: buyer(opts.email === undefined ? 'ana@ejemplo.com' : opts.email),
      fulfillment: delivery ? 'DELIVERY' : 'PICKUP',
      paymentMethod: delivery ? 'CASH_ON_DELIVERY' : 'CASH_ON_PICKUP',
      ...(delivery
        ? {
            delivery: {
              ...POCITOS,
              confirmed: true,
              addressText: 'Benito Blanco 1000',
            },
          }
        : {}),
    };
    const row = await storeRow(ctx);
    const q = await checkout.quote(row, body as PlaceOrderDto, mode);
    return placement.place(
      row,
      { ...body, acceptedQuoteHash: q.quoteHash } as PlaceOrderDto,
      key(),
      mode,
    );
  }

  const act = (ctx: Ctx, id: string, body: Body) =>
    http().post(`${O}/${id}/actions`).set(ctx.h).send(body);
  const versionOf = async (id: string) =>
    (await prisma.commerceOrder.findUniqueOrThrow({ where: { id } })).version;
  const worker = (n = 1) => `test-worker-${n}`;
  /** Procesa todo lo pendiente de esta suite (outbox y envíos). */
  const drain = async (now = new Date()) => {
    for (let i = 0; i < 10; i++) {
      const a = await outbox.processOnce(worker(), 100, now);
      const b = await sender.sendOnce(worker(), 100, now);
      if (!a.claimed && !b.claimed) break;
    }
  };
  const alertsOf = (biz: string) =>
    prisma.commerceStoreAlert.findMany({
      where: { businessId: biz },
      orderBy: { seq: 'asc' },
    });
  const notificationsOf = (orderId: string) =>
    prisma.commerceNotification.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
    });
  const inboxFor = (orderId: string) =>
    mailer.inbox.filter(
      (m) =>
        m.idempotencyKey &&
        notificationIds.has(m.idempotencyKey) &&
        notificationOrder.get(m.idempotencyKey) === orderId,
    );
  const notificationIds = new Set<string>();
  const notificationOrder = new Map<string, string>();
  const refreshInboxIndex = async () => {
    const rows = await prisma.commerceNotification.findMany({
      where: { businessId: { in: businesses } },
      select: { id: true, orderId: true },
    });
    for (const r of rows) {
      notificationIds.add(r.id);
      notificationOrder.set(r.id, r.orderId);
    }
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'flk-notif-'));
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
    await app.listen(0);
    baseUrl = `http://127.0.0.1:${(app.getHttpServer() as unknown as { address(): AddressInfo }).address().port}`;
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
    alerts = moduleRef.get(OrderAlertsService);
    ops = moduleRef.get(CommerceOpsService);
  });

  afterAll(async () => {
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

  beforeEach(() => {
    mailer.failNext = 0;
    mailer.failPermanently = false;
  });

  // ── Outbox → alertas y avisos ─────────────────────────────────────────

  it('un pedido confirmado produce su alerta y su email; reprocesar no duplica nada', async () => {
    const ctx = await store('outbox');
    const p = await product(ctx);
    const { order } = await place(ctx, p.id);
    await drain();
    await refreshInboxIndex();

    const fresh = await alertsOf(ctx.biz);
    expect(fresh.map((a) => [a.kind, a.message])).toEqual([
      ['NEW_ORDER', `Nuevo pedido #${order.number} · retiro`],
    ]);
    const notes = await notificationsOf(order.id);
    expect(notes.map((n) => [n.template, n.status])).toEqual([
      ['ORDER_CONFIRMATION', 'SENT'],
    ]);
    expect(inboxFor(order.id)).toHaveLength(1);
    expect(inboxFor(order.id)[0].text).toContain('/pedido/[enlace]');
    expect(JSON.stringify(fresh)).not.toContain('Ana');

    // El mismo evento vuelve a la cola (un reintento, un worker que murió): nada se duplica.
    await prisma.commerceOrderOutbox.updateMany({
      where: { orderId: order.id },
      data: { status: 'PENDING', dispatchedAt: null },
    });
    await prisma.commerceNotification.updateMany({
      where: { orderId: order.id },
      data: { status: 'PENDING' },
    });
    await drain();
    expect(await alertsOf(ctx.biz)).toHaveLength(1);
    expect(await notificationsOf(order.id)).toHaveLength(1);
    expect(inboxFor(order.id)).toHaveLength(1); // el proveedor recibe la misma clave de idempotencia
  });

  it('un worker que muere a mitad: el arrendamiento vence y otro termina el trabajo, una sola vez', async () => {
    const ctx = await store('reinicio');
    const p = await product(ctx);
    const { order } = await place(ctx, p.id);
    const now = new Date();
    // El worker 1 toma el evento y "se reinicia" sin terminar.
    const taken = await outbox.claim(worker(1), 100, now, businesses);
    expect(taken.some((e) => e.orderId === order.id)).toBe(true);
    // Antes de que venza, otro worker no lo toca.
    expect(
      (
        await outbox.claim(
          worker(2),
          100,
          new Date(now.getTime() + 30_000),
          businesses,
        )
      ).some((e) => e.orderId === order.id),
    ).toBe(false);
    // Vencido el arrendamiento, el worker 2 lo procesa.
    await drain(new Date(now.getTime() + 61_000));
    const row = await prisma.commerceOrderOutbox.findFirstOrThrow({
      where: { orderId: order.id },
    });
    expect(row).toMatchObject({ status: 'DISPATCHED', attempts: 2 });
    expect(await alertsOf(ctx.biz)).toHaveLength(1);
  });

  it('cuatro workers a la vez sobre 25 eventos: cada uno se procesa exactamente una vez', async () => {
    const ctx = await store('workers');
    const p = await product(ctx);
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) ids.push((await place(ctx, p.id)).order.id);
    await Promise.all(
      [1, 2, 3, 4].map((n) => outbox.processOnce(worker(n), 10)),
    );
    await Promise.all(
      [1, 2, 3, 4].map((n) => outbox.processOnce(worker(n), 10)),
    );
    const rows = await prisma.commerceOrderOutbox.findMany({
      where: { orderId: { in: ids } },
    });
    expect(
      rows.every((r) => r.status === 'DISPATCHED' && r.attempts === 1),
    ).toBe(true);
    expect(
      (await alertsOf(ctx.biz)).filter((a) => a.kind === 'NEW_ORDER'),
    ).toHaveLength(25);
    expect(
      await prisma.commerceNotification.count({
        where: { orderId: { in: ids } },
      }),
    ).toBe(25);
    await Promise.all([1, 2, 3].map((n) => sender.sendOnce(worker(n), 10)));
    await Promise.all([1, 2, 3].map((n) => sender.sendOnce(worker(n), 10)));
    await Promise.all([1, 2, 3].map((n) => sender.sendOnce(worker(n), 10)));
    expect(
      await prisma.commerceNotification.count({
        where: { orderId: { in: ids }, status: 'SENT' },
      }),
    ).toBe(25);
  });

  it('proveedor de email caído: reintenta con espera creciente y después envía; caído siempre: DEAD y alerta', async () => {
    const ctx = await store('proveedor');
    const p = await product(ctx);
    const { order } = await place(ctx, p.id);
    const t0 = new Date();
    await outbox.processOnce(worker(), 100, t0);
    mailer.failNext = 2;
    await sender.sendOnce(worker(), 100, t0);
    let n = (await notificationsOf(order.id))[0];
    expect(n).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      errorClass: 'PROVIDER_UNAVAILABLE',
    });
    expect(n.nextAttemptAt.getTime()).toBeGreaterThan(t0.getTime());
    // Antes del próximo intento no se toca.
    expect((await sender.sendOnce(worker(), 100, t0)).claimed).toBe(0);
    await sender.sendOnce(worker(), 100, new Date(t0.getTime() + 20_000)); // 2.º intento: falla
    await sender.sendOnce(worker(), 100, new Date(t0.getTime() + 60_000)); // 3.º: sale
    n = (await notificationsOf(order.id))[0];
    expect(n).toMatchObject({ status: 'SENT', attempts: 3 });

    const other = await place(ctx, p.id);
    await outbox.processOnce(worker(), 100);
    mailer.failPermanently = true;
    await sender.sendOnce(worker(), 100);
    expect((await notificationsOf(other.order.id))[0]).toMatchObject({
      status: 'DEAD',
      errorClass: 'PROVIDER_REJECTED',
    });
    const failed = (await alertsOf(ctx.biz)).filter(
      (a) => a.kind === 'NOTIFICATION_FAILED',
    );
    expect(failed).toHaveLength(1);
    expect(failed[0].message).toContain(`#${other.order.number}`);
  });

  it('un evento que falla al procesarse se reintenta y, agotado, queda DEAD (dead-letter) y se puede reencolar', async () => {
    const ctx = await store('dead');
    const p = await product(ctx);
    const { order } = await place(ctx, p.id);
    const spy = jest
      .spyOn(outbox, 'handle')
      .mockRejectedValue(new Error('boom'));
    try {
      let at = new Date();
      for (let i = 0; i < OUTBOX_MAX_ATTEMPTS; i++) {
        await outbox.processOnce(worker(), 100, at);
        at = new Date(at.getTime() + 3_600_000);
      }
    } finally {
      spy.mockRestore();
    }
    const row = await prisma.commerceOrderOutbox.findFirstOrThrow({
      where: { orderId: order.id },
    });
    expect(row).toMatchObject({
      status: 'DEAD',
      attempts: OUTBOX_MAX_ATTEMPTS,
    });
    expect(row.lastError).toContain('boom');
    const snap = await ops.snapshot(ctx.biz);
    expect(snap.outbox).toMatchObject({ dead: 1 });
    expect(await outbox.requeue(row.id)).toBe(true);
    await drain();
    expect(
      await prisma.commerceOrderOutbox.findUniqueOrThrow({
        where: { id: row.id },
      }),
    ).toMatchObject({ status: 'DISPATCHED', requeuedCount: 1 });
    expect(
      (await ops.snapshot(ctx.biz)).outbox.reprocessed,
    ).toBeGreaterThanOrEqual(1);
  });

  it('pedidos de prueba y compradores sin email: nunca sale un email, queda registrado por qué', async () => {
    const ctx = await store('sinenvio');
    const p = await product(ctx);
    const demo = await place(ctx, p.id, { mode: 'preview' });
    const noEmail = await place(ctx, p.id, { email: null });
    await drain();
    await refreshInboxIndex();
    expect(
      (await notificationsOf(demo.order.id)).map((n) => [
        n.status,
        n.skipReason,
      ]),
    ).toEqual([['SKIPPED', 'TEST_ORDER']]);
    expect(
      (await notificationsOf(noEmail.order.id)).map((n) => [
        n.status,
        n.skipReason,
      ]),
    ).toEqual([['SKIPPED', 'NO_EMAIL']]);
    expect(inboxFor(demo.order.id)).toHaveLength(0);
    expect(inboxFor(noEmail.order.id)).toHaveLength(0);
    // La alerta interna del panel sí existe, marcada como prueba.
    const demoAlert = (await alertsOf(ctx.biz)).find(
      (a) => a.orderId === demo.order.id,
    )!;
    expect(demoAlert).toMatchObject({
      test: true,
      message: expect.stringContaining('Prueba ·'),
    });
    // Sin email, el seguimiento web funciona igual.
    await http()
      .get(`${PUB}/${ctx.subdomain}/orders/${noEmail.order.trackingToken}`)
      .expect(200);
  });

  it('cada negocio ve solo sus alertas y avisos', async () => {
    const a = await store('alertasA');
    const b = await store('alertasB');
    const pa = await product(a);
    await place(a, pa.id);
    await drain();
    const listA = await http().get(`${O}/alerts`).set(a.h).expect(200);
    const listB = await http().get(`${O}/alerts`).set(b.h).expect(200);
    expect(listA.body.alerts.length).toBeGreaterThanOrEqual(1);
    expect(listB.body.alerts).toEqual([]);
    await http()
      .post(`${O}/alerts/read`)
      .set(b.h)
      .send({ all: true })
      .expect(200);
    expect(
      (await http().get(`${O}/alerts`).set(a.h).expect(200)).body.unread,
    ).toBeGreaterThanOrEqual(1);
  });

  // ── Alertas por demora (D3) ───────────────────────────────────────────

  it('sin responder a los 5 min y por vencer: una sola alerta cada una; al aceptar quedan resueltas', async () => {
    const ctx = await store('demora');
    const p = await product(ctx);
    const { order } = await place(ctx, p.id);
    await drain();
    const placed = (
      await prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })
    ).placedAt;
    const at4 = new Date(placed.getTime() + 4 * 60_000);
    const at6 = new Date(placed.getTime() + 6 * 60_000);
    const at18 = new Date(placed.getTime() + 18 * 60_000);
    await alerts.scanTimers(at4);
    expect((await alertsOf(ctx.biz)).map((x) => x.kind)).toEqual(['NEW_ORDER']);
    await alerts.scanTimers(at6);
    await alerts.scanTimers(at6);
    await alerts.scanTimers(at18);
    await alerts.scanTimers(at18);
    const kinds = (await alertsOf(ctx.biz)).map((x) => x.kind);
    expect(kinds).toEqual(['NEW_ORDER', 'ATTENTION_DELAY', 'EXPIRING_SOON']);
    await act(ctx, order.id, { action: 'ACCEPT', version: 0 }).expect(200);
    await drain();
    const after = await alertsOf(ctx.biz);
    expect(after.every((x) => x.handledAt !== null)).toBe(true);
    const list = await http().get(`${O}/alerts`).set(ctx.h).expect(200);
    expect(list.body.alerts.map((x: Body) => x.state)).toEqual([
      'HANDLED',
      'HANDLED',
      'HANDLED',
    ]);
  });

  it('un pedido cobrado no recibe la alerta "por vencer" (nunca vence solo)', async () => {
    const ctx = await store('cobrado');
    const p = await product(ctx);
    const { order } = await place(ctx, p.id);
    await http()
      .post(`${O}/${order.id}/payment/cash`)
      .set(ctx.h)
      .send({})
      .expect(200);
    const placed = (
      await prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })
    ).placedAt;
    await alerts.scanTimers(new Date(placed.getTime() + 18 * 60_000));
    expect((await alertsOf(ctx.biz)).map((x) => x.kind)).not.toContain(
      'EXPIRING_SOON',
    );
  });

  // ── Seguimiento del comprador ─────────────────────────────────────────

  it('seguimiento: token válido muestra el pedido sin datos personales; inválido, de otra tienda o de prueba: 404', async () => {
    const ctx = await store('seguir');
    const other = await store('seguirB');
    const p = await product(ctx, { name: 'Latte', price: '150.00' });
    const { order } = await place(ctx, p.id);
    const res = await http()
      .get(`${PUB}/${ctx.subdomain}/orders/${order.trackingToken}`)
      .expect(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['x-robots-tag']).toContain('noindex');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.body).toMatchObject({
      number: order.number,
      status: { title: 'Pedido recibido' },
      payment: { status: 'PENDING', title: 'Pagás en efectivo al retirar' },
      items: [{ name: 'Latte', quantity: 1, total: '150.00' }],
      actions: { cancel: true, requestCancellation: false },
    });
    expect(res.body.steps.map((x: Body) => [x.label, x.state])).toEqual([
      ['Recibido', 'done'],
      ['Aceptado', 'current'],
      ['En preparación', 'todo'],
      ['Listo para retirar', 'todo'],
      ['Retirado', 'todo'],
    ]);
    const json = JSON.stringify(res.body);
    expect(json).not.toContain('Ana');
    expect(json).not.toContain('ejemplo.com');
    expect(json).not.toContain('5989');
    expect(json).not.toContain(order.id);

    // Enumeración: el número, un token parecido o el de otra tienda no sirven.
    for (const bad of [
      String(order.number),
      order.trackingToken!.slice(0, -1) +
        (order.trackingToken!.endsWith('A') ? 'B' : 'A'),
      'x'.repeat(43),
    ]) {
      await http().get(`${PUB}/${ctx.subdomain}/orders/${bad}`).expect(404);
    }
    await http()
      .get(`${PUB}/${other.subdomain}/orders/${order.trackingToken}`)
      .expect(404);
    const demo = await place(ctx, p.id, { mode: 'preview' });
    await http()
      .get(`${PUB}/${ctx.subdomain}/orders/${demo.order.trackingToken}`)
      .expect(404);
    await http()
      .get(`/commerce/storefront/preview/orders/${demo.order.trackingToken}`)
      .set(ctx.h)
      .expect(200);
  });

  it('enlace vencido: 410; rotarlo desde el panel invalida el anterior', async () => {
    const ctx = await store('vencido');
    const p = await product(ctx);
    const { order } = await place(ctx, p.id);
    const url = (t: string) => `${PUB}/${ctx.subdomain}/orders/${t}`;
    const rotated = await http()
      .post(`${O}/${order.id}/tracking-link`)
      .set(ctx.h)
      .expect(200);
    await http().get(url(order.trackingToken!)).expect(404);
    await http().get(url(rotated.body.token)).expect(200);
    expect(rotated.body.token).toBe(trackingToken(order.id, 2));
    await prisma.commerceOrder.update({
      where: { id: order.id },
      data: { trackingTokenExpiresAt: new Date(Date.now() - 1000) },
    });
    const gone = await http().get(url(rotated.body.token)).expect(410);
    expect(gone.body.code).toBe('TRACKING_EXPIRED');
    expect(
      await prisma.auditLog.count({
        where: {
          entityId: order.id,
          action: 'COMMERCE_ORDER_TRACKING_LINK_ROTATED',
        },
      }),
    ).toBe(1);
  });

  it('el seguimiento acompaña el estado real: retiro y delivery con sus propios pasos', async () => {
    const ctx = await store('pasos');
    const p = await product(ctx, { price: '400.00' });
    const pick = await place(ctx, p.id);
    const deliv = await place(ctx, p.id, { fulfillment: 'DELIVERY' });
    for (const [action, v] of [
      ['ACCEPT', 0],
      ['START_PREPARING', 1],
      ['MARK_READY', 2],
    ] as const) {
      await act(ctx, pick.order.id, { action, version: v }).expect(200);
    }
    const t1 = await http()
      .get(`${PUB}/${ctx.subdomain}/orders/${pick.order.trackingToken}`)
      .expect(200);
    expect(t1.body.status.title).toBe('Listo para retirar');
    expect(t1.body.steps.map((x: Body) => x.state)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'current',
    ]);
    for (const [action, v] of [
      ['ACCEPT', 0],
      ['DISPATCH', 1],
    ] as const) {
      await act(ctx, deliv.order.id, { action, version: v }).expect(200);
    }
    const t2 = await http()
      .get(`${PUB}/${ctx.subdomain}/orders/${deliv.order.trackingToken}`)
      .expect(200);
    expect(t2.body.steps.map((x: Body) => [x.label, x.state])).toEqual(
      [
        ['Recibido', 'done'],
        ['Aceptado', 'done'],
        ['En preparación', 'todo'],
        ['Listo', 'done'],
        ['En camino', 'done'],
        ['Entregado', 'current'],
      ].map(([l, st]) => [l, l === 'En preparación' ? 'done' : st]),
    );
    expect(t2.body).toMatchObject({
      status: { title: 'En camino' },
      delivery: { neighborhood: 'Pocitos' },
      actions: { reportDeliveryIssue: true },
    });
  });

  // ── Acciones del comprador ────────────────────────────────────────────

  it('cancelar antes de la aceptación: libera el stock, es idempotente y avisa; después ya no se puede', async () => {
    const ctx = await store('cancelar');
    const p = await product(ctx, { trackStock: true, stockQuantity: 3 });
    const { order } = await place(ctx, p.id);
    const url = `${PUB}/${ctx.subdomain}/orders/${order.trackingToken}`;
    const [one, two] = await Promise.all([
      http().post(`${url}/cancel`),
      http().post(`${url}/cancel`),
    ]);
    expect([one.status, two.status].sort()).toEqual([200, 200]);
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row).toMatchObject({
      status: 'CANCELLED',
      closedBy: 'BUYER',
      paymentStatus: 'VOIDED',
    });
    expect(
      (await prisma.commerceProduct.findUniqueOrThrow({ where: { id: p.id } }))
        .stockQuantity,
    ).toBe(3);
    expect(
      await prisma.commerceOrderEvent.count({
        where: { orderId: order.id, type: 'order_cancelled' },
      }),
    ).toBe(1);
    await drain();
    await refreshInboxIndex();
    expect(
      (await notificationsOf(order.id)).map((n) => n.template).sort(),
    ).toEqual(['ORDER_CANCELLED', 'ORDER_CONFIRMATION']);

    const accepted = await place(ctx, p.id);
    await act(ctx, accepted.order.id, { action: 'ACCEPT', version: 0 }).expect(
      200,
    );
    const denied = await http()
      .post(
        `${PUB}/${ctx.subdomain}/orders/${accepted.order.trackingToken}/cancel`,
      )
      .expect(409);
    expect(denied.body.code).toBe('CANNOT_CANCEL');
  });

  it('un pedido vencido no se reactiva: ni cancelar ni pedir cambia nada', async () => {
    const ctx = await store('vencido2');
    const p = await product(ctx);
    const { order } = await place(ctx, p.id);
    await prisma.commerceOrder.update({
      where: { id: order.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await http().get(`${O}?view=new`).set(ctx.h).expect(200); // barrido
    const url = `${PUB}/${ctx.subdomain}/orders/${order.trackingToken}`;
    const view = await http().get(url).expect(200);
    expect(view.body).toMatchObject({
      status: { title: 'No fue confirmado a tiempo' },
      state: 'CLOSED',
      payment: { title: 'Sin cobro' },
    });
    expect(view.body.actions).toEqual({
      cancel: false,
      requestCancellation: false,
      requestReturn: false,
      reportDeliveryIssue: false,
      withdraw: false,
    });
    await http().post(`${url}/cancel`).expect(409);
    await http()
      .post(`${url}/requests`)
      .send({ type: 'CANCELLATION' })
      .expect(422);
    expect(
      (
        await prisma.commerceOrder.findUniqueOrThrow({
          where: { id: order.id },
        })
      ).status,
    ).toBe('EXPIRED');
  });

  it('cancelar un pedido cobrado antes de aceptar: devolución pendiente, nunca "devuelto"', async () => {
    const ctx = await store('devolver');
    const p = await product(ctx);
    const { order } = await place(ctx, p.id);
    await http()
      .post(`${O}/${order.id}/payment/cash`)
      .set(ctx.h)
      .send({})
      .expect(200);
    const res = await http()
      .post(`${PUB}/${ctx.subdomain}/orders/${order.trackingToken}/cancel`)
      .expect(200);
    expect(res.body.payment).toMatchObject({
      status: 'REFUND_PENDING',
      title: 'Devolución pendiente',
    });
    expect(res.body.payment.detail).toContain('Todavía no está hecha');
    await drain();
    expect((await alertsOf(ctx.biz)).map((a) => a.kind)).toContain(
      'PAYMENT_REVIEW',
    );
  });

  it('solicitudes: comprobante, una sola abierta por tipo aunque se repita, aparece en el panel y se responde con auditoría', async () => {
    const ctx = await store('solicitud');
    const p = await product(ctx);
    const { order } = await place(ctx, p.id);
    await act(ctx, order.id, { action: 'ACCEPT', version: 0 }).expect(200);
    const url = `${PUB}/${ctx.subdomain}/orders/${order.trackingToken}/requests`;
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        http()
          .post(url)
          .send({ type: 'CANCELLATION', message: 'Me equivoqué de dirección' }),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const receipts = new Set(results.map((r) => r.body.receipt.receiptNumber));
    expect(receipts.size).toBe(1);
    expect(
      await prisma.commerceOrderRequest.count({ where: { orderId: order.id } }),
    ).toBe(1);
    // Devolución no corresponde todavía (no se entregó); problema de entrega en un retiro, tampoco.
    await http().post(url).send({ type: 'RETURN' }).expect(422);
    await http().post(url).send({ type: 'DELIVERY_ISSUE' }).expect(422);

    await drain();
    const reqAlert = (await alertsOf(ctx.biz)).find(
      (a) => a.kind === 'CANCELLATION_REQUEST',
    )!;
    expect(reqAlert.message).toContain([...receipts][0]);
    await refreshInboxIndex();
    expect((await notificationsOf(order.id)).map((n) => n.template)).toContain(
      'REQUEST_RECEIPT',
    );

    const detail = await http().get(`${O}/${order.id}`).set(ctx.h).expect(200);
    const requestId = detail.body.requests[0].id;
    await http()
      .post(`${O}/${order.id}/requests/${requestId}/decision`)
      .set(ctx.h)
      .send({ decision: 'ACCEPT', version: await versionOf(order.id) })
      .expect(200);
    await drain();
    expect(
      (
        await prisma.commerceStoreAlert.findUniqueOrThrow({
          where: { id: reqAlert.id },
        })
      ).handledAt,
    ).not.toBeNull();
    expect(
      await prisma.auditLog.count({
        where: {
          entityId: requestId,
          action: 'COMMERCE_ORDER_REQUEST_DECIDED',
        },
      }),
    ).toBe(1);
    const track = await http()
      .get(`${PUB}/${ctx.subdomain}/orders/${order.trackingToken}`)
      .expect(200);
    expect(track.body).toMatchObject({
      status: { title: 'Pedido cancelado' },
      requests: [{ type: 'CANCELLATION', status: 'ACCEPTED' }],
    });
  });

  it('problema con la entrega y devolución después de entregar', async () => {
    const ctx = await store('entrega');
    const p = await product(ctx, { price: '400.00' });
    const { order } = await place(ctx, p.id, { fulfillment: 'DELIVERY' });
    for (const [action, v] of [
      ['ACCEPT', 0],
      ['DISPATCH', 1],
      ['MARK_DELIVERED', 2],
    ] as const) {
      await act(ctx, order.id, { action, version: v }).expect(200);
    }
    const url = `${PUB}/${ctx.subdomain}/orders/${order.trackingToken}/requests`;
    const issue = await http()
      .post(url)
      .send({ type: 'DELIVERY_ISSUE', message: 'Llegó frío' })
      .expect(201);
    const ret = await http().post(url).send({ type: 'RETURN' }).expect(201);
    expect(issue.body.receipt.receiptNumber).not.toBe(
      ret.body.receipt.receiptNumber,
    );
    await drain();
    const kinds = (await alertsOf(ctx.biz)).map((a) => a.kind);
    expect(kinds).toEqual(
      expect.arrayContaining(['DELIVERY_ISSUE', 'RETURN_REQUEST']),
    );
  });

  it('arrepentimiento por el botón: solo con número y contacto de un pedido real; nunca se rechaza solo', async () => {
    const ctx = await store('arrepentimiento');
    const p = await product(ctx);
    const { order } = await place(ctx, p.id);
    await act(ctx, order.id, { action: 'ACCEPT', version: 0 }).expect(200);
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    const svc = app.get(OrderTrackingService);
    const store_ = await storeRow(ctx);
    await expect(
      svc.withdrawalByForm(store_, order.number, '099 000 000', null, 'public'),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      svc.withdrawalByForm(
        store_,
        order.number + 50,
        row.buyerPhoneE164,
        null,
        'public',
      ),
    ).rejects.toMatchObject({ status: 404 });
    const ok = await svc.withdrawalByForm(
      store_,
      order.number,
      row.buyerPhoneE164,
      'No lo quiero',
      'public',
    );
    expect(ok.receipt).toMatchObject({
      type: 'WITHDRAWAL',
      status: 'OPEN',
      outOfTerm: false,
    });
    // Endpoint público apagado mientras no haya compras públicas.
    await http()
      .post(`${PUB}/${ctx.subdomain}/withdrawal`)
      .send({ number: order.number, contact: row.buyerPhoneE164 })
      .expect(404);
  });

  it('recuperar el enlace: misma respuesta siempre; el enlace va solo al email con que se compró', async () => {
    const ctx = await store('recuperar');
    const p = await product(ctx);
    const { order } = await place(ctx, p.id);
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    const svc = app.get(OrderTrackingService);
    const store_ = await storeRow(ctx);
    const miss = await svc.recover(
      store_,
      order.number,
      'otro@ejemplo.com',
      'public',
    );
    const hit = await svc.recover(
      store_,
      order.number,
      row.buyerPhoneE164,
      'public',
    );
    expect(hit).toEqual(miss);
    const links = await prisma.commerceNotification.findMany({
      where: { orderId: order.id, template: 'TRACKING_LINK' },
    });
    expect(links).toHaveLength(1);
    await sender.sendOnce(worker(), 100);
    await refreshInboxIndex();
    expect(
      inboxFor(order.id).some(
        (m) => m.to === 'ana@ejemplo.com' && m.subject.includes('enlace'),
      ),
    ).toBe(true);
  });

  // ── Tiempo real ───────────────────────────────────────────────────────

  it('tiempo real: al conectar recupera lo perdido desde la base y empuja las alertas nuevas', async () => {
    const ctx = await store('sse');
    const p = await product(ctx);
    await place(ctx, p.id);
    await drain();
    const first = (await alertsOf(ctx.biz))[0];

    const events = await new Promise<string>((resolve, reject) => {
      let buffer = '';
      const req = httpRequest(
        `${baseUrl}/commerce/orders/events?after=${first.seq - 1}`,
        { headers: ctx.h },
        (res) => {
          expect(res.headers['content-type']).toContain('text/event-stream');
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            buffer += chunk;
            // Primero la que se "perdió" (reconexión), después una nueva.
            if (
              buffer.includes(`id: ${first.seq}`) &&
              !buffer.includes('second-done')
            ) {
              buffer += 'second-done';
              void place(ctx, p.id).then(() => drain());
            }
            if ((buffer.match(/event: alert/g) ?? []).length >= 2) {
              req.destroy();
              resolve(buffer);
            }
          });
        },
      );
      req.on('error', (e) => (buffer ? resolve(buffer) : reject(e)));
      req.end();
      setTimeout(() => {
        req.destroy();
        resolve(buffer);
      }, 30_000);
    });
    expect(events).toContain('event: hello');
    expect((events.match(/event: alert/g) ?? []).length).toBeGreaterThanOrEqual(
      2,
    );
    expect(events).toContain(`id: ${first.seq}`);
    expect(events).not.toContain('Ana');
  });

  it('métricas de operación: pendientes, enviados, fallidos y pedidos que necesitan intervención', async () => {
    const ctx = await store('ops');
    const p = await product(ctx);
    await place(ctx, p.id);
    const before = await http().get(`${O}/ops`).set(ctx.h).expect(200);
    expect(before.body.outbox.pending).toBeGreaterThanOrEqual(1);
    await drain();
    const after = await http().get(`${O}/ops`).set(ctx.h).expect(200);
    expect(after.body).toMatchObject({
      outbox: { pending: 0, lagging: false },
      notifications24h: { sent: 1 },
    });
    const viewer = await createTestUser(prisma, `${s}-ops-v`);
    users.push(viewer.id);
    await createTestMembership(
      prisma,
      viewer.id,
      ctx.biz,
      MembershipRole.VIEWER,
    );
    await http()
      .get(`${O}/ops`)
      .set({ 'x-test-user-id': viewer.id, 'x-business-id': ctx.biz })
      .expect(403);
    await http().get('/platform/commerce/ops').set(ctx.h).expect(403);
  });
});
