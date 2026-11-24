import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import {
  BenefitType,
  CommerceLoyaltyCreditStatus as Status,
  CommerceOrderStatus,
  CommercePaymentStatus,
  CustomerSegment,
  ExperienceVersion,
  MembershipRole,
} from '@prisma/client';
import { randomBytes, randomUUID } from 'crypto';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { App } from 'supertest/types';
import { HttpExceptionFilter } from '../../../common/filters/http-exception.filter';
import { localDayKey } from '../../../common/utils/timezone.util';
import { PrismaModule } from '../../../prisma/prisma.module';
import { PrismaService } from '../../../prisma/prisma.service';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import {
  createTestBusiness,
  createTestMembership,
  createTestUser,
  makeTestSuffix,
} from '../../reviews/reviews.test-helpers';
import { RewardGoalOrchestratorService } from '../../reward-goals/reward-goal-orchestrator.service';
import { CommerceModule } from '../commerce.module';
import { GEOCODER, type GeocoderProvider } from '../geo/geocoder';
import {
  COMMERCE_MAILER,
  SimulatedMailer,
} from '../notifications/commerce-mailer';
import { OrdersModule } from '../orders/orders.module';
import {
  ONLINE_PAYMENT_PROVIDER,
  SimulatedPaymentProvider,
} from '../orders/payment-provider';
import { LocalObjectStorage } from '../storage/local-object-storage';
import { OBJECT_STORAGE } from '../storage/object-storage';
import { StorefrontModule } from '../storefront/storefront.module';
import { CommerceLoyaltyService } from '../loyalty/commerce-loyalty.service';
import { FlikkerAccountSessionsRepository } from '../../flikker-account/flikker-account-sessions.repository';
import { trackingToken, trackingTokenHash } from '../orders/tracking-token';
import { MyPurchasesService } from './my-purchases.service';

/**
 * C5.5 — Mi Flikker → Mis compras, contra Postgres real: acceso, lista,
 * sello real, detalle histórico y enlace de seguimiento.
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
      isPlatformAdmin: false,
    };
    return true;
  }
}

const noGeocoder: GeocoderProvider = {
  name: 'geoapify',
  search: () => Promise.resolve([]),
};
const TZ = 'America/Montevideo';
const HOUR = 60 * 60 * 1000;

/** Mediodía (Montevideo) de hace `days` días: nunca cerca de la medianoche local. */
function middayDaysAgo(days: number) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  d.setUTCHours(15, 0, 0, 0);
  return d;
}

describe('Flikker Commerce — C5.5 Mis compras en Mi Flikker (integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let loyalty: CommerceLoyaltyService;
  let orchestrator: RewardGoalOrchestratorService;
  let purchases: MyPurchasesService;
  let sessions: FlikkerAccountSessionsRepository;
  let dir: string;
  const accounts: string[] = [];
  const s = makeTestSuffix();
  const businesses: string[] = [];
  const users: string[] = [];
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'c55-'));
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
      .useValue(new SimulatedMailer())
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
    loyalty = moduleRef.get(CommerceLoyaltyService);
    orchestrator = moduleRef.get(RewardGoalOrchestratorService);
    purchases = moduleRef.get(MyPurchasesService);
    sessions = moduleRef.get(FlikkerAccountSessionsRepository);
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
    await prisma.commerceOrder.deleteMany({ where });
    await prisma.commerceProduct.deleteMany({ where });
    await prisma.commerceStore.deleteMany({ where });
    await prisma.rewardGoalBonusStamp.deleteMany({ where });
    await prisma.checkinFeedback.deleteMany({ where });
    await prisma.benefitParticipation.deleteMany({ where });
    await prisma.customerRewardGoal.deleteMany({ where });
    await prisma.retentionDecisionLog
      .deleteMany({ where })
      .catch(() => undefined);
    await prisma.visit.deleteMany({ where });
    await prisma.benefit.deleteMany({ where });
    await prisma.retentionIncentiveDefinition.deleteMany({ where });
    await prisma.retentionSettings.deleteMany({ where });
    await prisma.customer.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.membership.deleteMany({ where });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.flikkerAccount.deleteMany({
      where: { id: { in: accounts } },
    });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // ── Fixtures ────────────────────────────────────────────────────────────

  interface World {
    biz: string;
    storeId: string;
    customerId: string;
    goalId: string | null;
    owner: string;
    h: Record<string, string>;
  }

  let n = 0;
  async function world(
    opts: {
      pass?: boolean;
      stamps?: boolean;
      minAmount?: string | null;
      target?: number;
      goal?: boolean;
    } = {},
  ): Promise<World> {
    const label = `${s}-${++n}`;
    const b = await createTestBusiness(prisma, `c55-${label}`);
    await prisma.business.update({
      where: { id: b.id },
      data: { experienceVersion: ExperienceVersion.CHECKIN_V2, timezone: TZ },
    });
    businesses.push(b.id);
    const u = await createTestUser(prisma, `c55-${label}-o`);
    users.push(u.id);
    await createTestMembership(prisma, u.id, b.id, MembershipRole.OWNER);
    const store = await prisma.commerceStore.create({
      data: {
        businessId: b.id,
        status: 'ACTIVE',
        publicName: `Tienda ${label}`,
        currency: 'UYU',
        timezone: TZ,
        loyaltyStampsEnabled: opts.stamps ?? true,
        loyaltyMinAmount: opts.minAmount ?? null,
      },
    });
    await prisma.retentionSettings.create({
      data: { businessId: b.id, rewardGoalsEnabled: opts.pass ?? true },
    });
    const incentive = await prisma.retentionIncentiveDefinition.create({
      data: {
        businessId: b.id,
        name: 'Café gratis',
        type: BenefitType.gift,
        active: true,
        rewardGoalEligible: true,
      },
    });
    const customer = await prisma.customer.create({
      data: {
        id: randomUUID(),
        businessId: b.id,
        name: `Cliente ${label}`,
        phoneE164: `+5989${String(Date.now()).slice(-7)}`,
        origin: 'test',
      },
    });
    let goalId: string | null = null;
    if (opts.goal ?? true) {
      const goal = await prisma.customerRewardGoal.create({
        data: {
          businessId: b.id,
          customerId: customer.id,
          incentiveDefinitionId: incentive.id,
          startingVisitCount: 0,
          targetAdditionalVisits: opts.target ?? 10,
          reasonCode: 'TEST',
          segmentAtCreation: CustomerSegment.NEW,
          activatedAt: middayDaysAgo(20),
          createdAt: middayDaysAgo(20),
        },
      });
      goalId = goal.id;
    }
    return {
      biz: b.id,
      storeId: store.id,
      customerId: customer.id,
      goalId,
      owner: u.id,
      h: { 'x-test-user-id': u.id, 'x-business-id': b.id },
    };
  }

  let orderN = 0;
  async function order(
    w: World,
    opts: {
      status?: CommerceOrderStatus;
      paymentStatus?: CommercePaymentStatus;
      test?: boolean;
      guest?: boolean;
      subtotal?: string;
      completedAt?: Date | null;
    } = {},
  ) {
    const status = opts.status ?? 'COMPLETED';
    const completedAt =
      opts.completedAt !== undefined
        ? opts.completedAt
        : status === 'COMPLETED'
          ? middayDaysAgo(2)
          : null;
    const subtotal = opts.subtotal ?? '500.00';
    return prisma.commerceOrder.create({
      data: {
        businessId: w.biz,
        storeId: w.storeId,
        number: ++orderN,
        test: opts.test ?? false,
        idempotencyKey: randomBytes(16).toString('hex'),
        quoteHash: randomBytes(32).toString('hex'),
        status,
        paymentStatus: opts.paymentStatus ?? 'PAID',
        paymentMethod: 'CASH_ON_PICKUP',
        fulfillment: 'PICKUP',
        customerId: opts.guest ? null : w.customerId,
        buyerName: 'Comprador de prueba',
        buyerPhoneE164: '+59899000000',
        currency: 'UYU',
        subtotal,
        deliveryFee: '0.00',
        total: subtotal,
        storeSnapshot: {},
        termsVersion: 'test',
        withdrawal: {},
        completedAt,
        paidAt: opts.paymentStatus === 'PENDING' ? null : completedAt,
      },
    });
  }

  async function visit(w: World, at: Date) {
    return prisma.visit.create({
      data: {
        businessId: w.biz,
        customerId: w.customerId,
        occurredAt: at,
        visitDayKey: localDayKey(at, TZ),
        verificationType: 'persistent_session',
      },
    });
  }

  async function progress(w: World) {
    const view = await orchestrator.currentView(w.biz, w.customerId);
    return view.goal;
  }

  // ── Fixtures de C5.5 ────────────────────────────────────────────────────

  type Body = Record<string, any>;
  let phoneN = 0;
  async function account() {
    const acc = await prisma.flikkerAccount.create({
      data: {
        phoneE164: `+5989${String(Date.now() + ++phoneN * 7).slice(-7)}`,
      },
    });
    accounts.push(acc.id);
    const { rawToken } = await sessions.issue(acc.id, 'jest');
    return { id: acc.id, token: rawToken };
  }
  /** Un pedido de `w` vinculado a la cuenta, con seguimiento válido. */
  async function purchase(
    w: World,
    accountId: string | null,
    opts: Parameters<typeof order>[1] & {
      placedAt?: Date;
      data?: Record<string, unknown>;
    } = {},
  ) {
    const o = await order(w, opts);
    return prisma.commerceOrder.update({
      where: { id: o.id },
      data: {
        flikkerAccountId: accountId,
        placedAt: opts.placedAt ?? o.placedAt,
        trackingTokenHash: trackingTokenHash(trackingToken(o.id, 1)),
        trackingTokenExpiresAt: new Date(Date.now() + 30 * 86_400_000),
        ...opts.data,
      },
    });
  }
  async function subdomain(w: World) {
    const sub = `c55${randomBytes(5).toString('hex')}`;
    await prisma.commerceStore.update({
      where: { id: w.storeId },
      data: { subdomain: sub },
    });
    return sub;
  }
  const base = '/public/flikker-account/purchases';
  const get = (token: string, path = '') =>
    http().get(`${base}${path}`).set('x-flikker-account-session', token);
  const kinds = async (token: string) =>
    Object.fromEntries(
      (await purchases.list(token)).items.map((i) => [i.ref, i.stamp.kind]),
    );

  // ── Acceso ─────────────────────────────────────────────────────────────

  it('solo con sesión central viva; la cuenta nunca se pasa por parámetro; respuestas privadas sin caché', async () => {
    const w = await world();
    const me = await account();
    await purchase(w, me.id);
    await http().get(base).expect(401);
    await get('x'.repeat(43)).expect(401);
    for (const q of ['flikkerAccountId', 'customerId', 'phone'])
      await get(me.token, `?${q}=${me.id}`).expect(400);
    await get(me.token, '?businessId=no-uuid').expect(400);
    await get(me.token, '?cursor=abc').expect(400);
    const ok = await get(me.token).expect(200);
    expect(ok.headers['cache-control']).toBe('private, no-store');
    expect((ok.body as Body).items).toHaveLength(1);
    await sessions.revoke(me.token);
    await get(me.token).expect(401);
  });

  it('una cuenta nunca ve compras de otra: lista, filtro, cursor, detalle y seguimiento', async () => {
    const w = await world();
    await subdomain(w);
    const me = await account();
    const other = await account();
    const theirs = await purchase(w, other.id);
    expect((await purchases.list(me.token)).items).toEqual([]);
    expect(
      (await purchases.list(me.token, { businessId: w.biz })).items,
    ).toEqual([]);
    const cursor = Buffer.from(
      `${new Date(Date.now() + 1e9).toISOString()}|${randomUUID()}`,
    ).toString('base64url');
    expect((await purchases.list(me.token, { cursor })).items).toEqual([]);
    expect(await purchases.merchants(me.token)).toEqual([]);
    const denied = await get(me.token, `/${theirs.id}`).expect(404);
    const unknown = await get(me.token, `/${randomUUID()}`).expect(404);
    expect((denied.body as Body).message).toBe((unknown.body as Body).message);
    await http()
      .post(`${base}/${theirs.id}/tracking`)
      .set('x-flikker-account-session', me.token)
      .expect(404);
  });

  it('invitado sin reclamar, pedido de prueba y teléfono de contacto propio: no aparecen', async () => {
    const w = await world();
    const me = await account();
    const { phoneE164 } = await prisma.flikkerAccount.findUniqueOrThrow({
      where: { id: me.id },
    });
    // Contacto (regalo) y cliente vinculado con mi teléfono: no son propiedad.
    await prisma.customer.update({
      where: { id: w.customerId },
      data: { flikkerAccountId: me.id },
    });
    const guest = await purchase(w, null, {
      guest: true,
      data: { buyerPhoneE164: phoneE164 },
    });
    await purchase(w, null, { data: { buyerPhoneE164: phoneE164 } });
    const test = await purchase(w, me.id, { test: true });
    expect((await purchases.list(me.token)).items).toEqual([]);
    await get(me.token, `/${test.id}`).expect(404);
    // Reclamada: aparece.
    await prisma.commerceOrder.update({
      where: { id: guest.id },
      data: { flikkerAccountId: me.id, customerId: w.customerId },
    });
    expect((await purchases.list(me.token)).items.map((i) => i.ref)).toEqual([
      guest.id,
    ]);
  });

  // ── Lista ──────────────────────────────────────────────────────────────

  it('una sola lista de varios comercios, de nueva a vieja, paginada sin repetir ni saltear (incluso con la misma hora)', async () => {
    const a = await world();
    const b = await world();
    const me = await account();
    const same = middayDaysAgo(3);
    for (let i = 0; i < 25; i++)
      await purchase(i % 2 ? a : b, me.id, {
        placedAt: i < 22 ? same : new Date(same.getTime() + i * 1000),
      });
    const first = await purchases.list(me.token);
    expect(first.items).toHaveLength(20);
    const second = await purchases.list(me.token, {
      cursor: first.nextCursor!,
    });
    expect(second.items).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    const all = [...first.items, ...second.items];
    expect(new Set(all.map((i) => i.ref)).size).toBe(25);
    const dates = all.map((i) => i.placedAt);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(new Set(all.map((i) => i.merchant.businessId)).size).toBe(2);
    const only = await purchases.list(me.token, { businessId: a.biz });
    expect(only.items).toHaveLength(12);
    expect(only.items.every((i) => i.merchant.businessId === a.biz)).toBe(true);
    expect(
      (await purchases.merchants(me.token)).map((m) => m.purchases).sort(),
    ).toEqual([12, 13]);
  });

  // ── Sello real ─────────────────────────────────────────────────────────

  it('sello: solo la primera compra del día suma; la segunda y la cubierta por visita no; la suma coincide con el progreso real', async () => {
    const w = await world();
    const me = await account();
    const d1 = middayDaysAgo(4);
    const d2 = middayDaysAgo(3);
    const first = await purchase(w, me.id, { completedAt: d1 });
    const second = await purchase(w, me.id, {
      completedAt: new Date(d1.getTime() + HOUR),
    });
    const visited = await purchase(w, me.id, { completedAt: d2 });
    for (const o of [first, second, visited]) {
      await loyalty.reconcileOrder(o.id, 'test');
    }
    await visit(w, d2);
    const k = await kinds(me.token);
    expect(k).toEqual({
      [first.id]: 'EFFECTIVE',
      [second.id]: 'SAME_DAY_PURCHASE',
      [visited.id]: 'COVERED_BY_VISIT',
    });
    expect((await progress(w))!.commerceStamps).toBe(
      Object.values(k).filter((x) => x === 'EFFECTIVE').length,
    );
    // Se devuelve la primera: la segunda pasa a ser la efectiva.
    await prisma.commerceOrder.update({
      where: { id: first.id },
      data: { paymentStatus: 'REFUNDED', refundedAt: new Date() },
    });
    await loyalty.reconcileOrder(first.id, 'refund');
    const after = await kinds(me.token);
    expect(after[first.id]).toBe('REVERSED');
    expect(after[second.id]).toBe('EFFECTIVE');
    expect((await progress(w))!.commerceStamps).toBe(1);
  });

  it('sello: sin tarjeta en curso o acreditado después de cerrarla no se cuenta como sumado', async () => {
    const w = await world();
    const me = await account();
    const at = middayDaysAgo(4);
    await prisma.customerRewardGoal.update({
      where: { id: w.goalId! },
      data: { status: 'CANCELLED', cancelledAt: middayDaysAgo(2) },
    });
    // Compra dentro de la ventana, pero acreditada (reclamo tardío) después del cierre.
    const late = await purchase(w, me.id, { completedAt: at });
    await loyalty.reconcileOrder(late.id, 'test');
    expect(
      await prisma.commerceLoyaltyCredit.findUniqueOrThrow({
        where: { orderId: late.id },
      }),
    ).toMatchObject({ status: Status.CREDITED });
    // El progreso real no se movió: nunca "+1".
    expect((await progress(w))?.commerceStamps ?? 0).toBe(0);
    expect((await kinds(me.token))[late.id]).toBe('NO_CARD');
  });

  it('sello: pendiente, por debajo del mínimo, sellos apagados, cancelado e incidencia en revisión', async () => {
    const me = await account();
    const w = await world({ minAmount: '1000.00' });
    const off = await world({ stamps: false });
    const open = await purchase(w, me.id, {
      status: 'PREPARING',
      paymentStatus: 'PENDING',
    });
    const low = await purchase(w, me.id);
    const disabled = await purchase(off, me.id);
    const closed = await purchase(w, me.id, {
      status: 'CANCELLED',
      paymentStatus: 'VOIDED',
      completedAt: null,
    });
    const rw = await world();
    const review = await purchase(rw, me.id, {
      completedAt: middayDaysAgo(6),
    });
    for (const o of [low, disabled, review])
      await loyalty.reconcileOrder(o.id, 'test');
    await prisma.commerceLoyaltyCredit.update({
      where: { orderId: review.id },
      data: {
        status: Status.REVERSED,
        reason: 'FULL_REFUND',
        reversedAt: new Date(),
        reviewStatus: 'OPEN',
        reviewReason: 'REWARD_ALREADY_UNLOCKED',
      },
    });
    const items = new Map(
      (await purchases.list(me.token)).items.map((i) => [i.ref, i]),
    );
    expect(items.get(open.id)!.stamp).toMatchObject({
      kind: 'PENDING',
      reason: 'NOT_COMPLETED',
    });
    expect(items.get(low.id)!.stamp).toMatchObject({
      kind: 'NOT_ELIGIBLE',
      reason: 'BELOW_MINIMUM',
    });
    expect(items.get(disabled.id)!.stamp).toMatchObject({
      kind: 'NOT_ELIGIBLE',
      reason: 'ONLINE_STAMPS_DISABLED',
    });
    expect(items.get(closed.id)).toMatchObject({
      stamp: { kind: 'NOT_ELIGIBLE', reason: 'ORDER_CLOSED' },
      status: { phase: 'CLOSED' },
    });
    expect(items.get(review.id)!.stamp).toMatchObject({
      kind: 'REVERSED',
      needsReview: true,
    });
    expect(items.get(open.id)!.status.phase).toBe('IN_PROGRESS');
  });

  // ── Detalle ────────────────────────────────────────────────────────────

  it('detalle: importes del snapshot, sin catálogo actual, sin datos personales, tokens ni secretos', async () => {
    const w = await world();
    const me = await account();
    const product = await prisma.commerceProduct.create({
      data: {
        businessId: w.biz,
        storeId: w.storeId,
        name: 'Nombre NUEVO',
        slug: `p-${randomBytes(4).toString('hex')}`,
        price: '9999.00',
        currency: 'UYU',
      },
    });
    const o = await purchase(w, me.id, {
      subtotal: '500.00',
      data: {
        discountTotal: '50.00',
        deliveryFee: '80.00',
        total: '530.00',
        refundedAmount: '100.00',
        buyerName: 'SECRETO NOMBRE',
        buyerEmail: 'secreto@x.uy',
        deliveryAddress: { text: 'Calle SECRETA 123' },
        items: {
          create: {
            businessId: w.biz,
            position: 0,
            productId: product.id,
            productName: 'Hamburguesa vieja',
            variantName: 'Doble',
            options: [{ optionId: 'x', name: 'Panceta', priceDelta: '20.00' }],
            basePrice: '230.00',
            optionsTotal: '20.00',
            unitPrice: '250.00',
            quantity: 2,
            lineTotal: '500.00',
            snapshot: {},
          },
        },
      },
    });
    const { body, headers } = await get(me.token, `/${o.id}`).expect(200);
    expect(headers['cache-control']).toBe('private, no-store');
    expect(body).toMatchObject({
      number: o.number,
      items: [
        {
          name: 'Hamburguesa vieja',
          variant: 'Doble',
          options: ['Panceta'],
          unitPrice: '250.00',
          quantity: 2,
          total: '500.00',
        },
      ],
      totals: {
        subtotal: '500.00',
        discount: '50.00',
        deliveryFee: '80.00',
        total: '530.00',
      },
      refund: { status: 'PARTIAL', amount: '100.00' },
    });
    const raw = JSON.stringify(body);
    for (const secret of [
      'SECRET',
      'secreto@',
      '+598',
      '9999',
      trackingToken(o.id, 1),
      o.trackingTokenHash!,
      w.customerId,
      me.id,
      o.idempotencyKey,
      product.id,
    ])
      expect(raw).not.toContain(secret);
  });

  it('comercio despublicado o suspendido: el historial queda, sin enlace a la tienda; suspendido = seguimiento en solo lectura; eliminado = se borra', async () => {
    const w = await world();
    const sub = await subdomain(w);
    const me = await account();
    const o = await purchase(w, me.id);
    const view = () => purchases.detail(me.token, o.id);
    expect((await view()).merchant.storeUrl).toBe(`https://${sub}.flikker.uy`);
    await prisma.commerceStore.update({
      where: { id: w.storeId },
      data: { status: 'CONFIGURED_UNPUBLISHED' },
    });
    expect(await view()).toMatchObject({
      merchant: { storeUrl: null },
      tracking: { available: true, readOnly: false },
    });
    await prisma.business.update({
      where: { id: w.biz },
      data: { status: 'SUSPENDED' },
    });
    expect(await view()).toMatchObject({
      merchant: { storeUrl: null },
      tracking: { available: true, readOnly: true },
    });
    expect((await purchases.list(me.token)).items).toHaveLength(1);
    await prisma.commerceOrder.deleteMany({ where: { businessId: w.biz } });
    expect((await purchases.list(me.token)).items).toEqual([]);
  });

  // ── Seguimiento ────────────────────────────────────────────────────────

  it('seguimiento: se deriva al pedirlo; vencido, revocado, sin enlace, sin tienda o sin secreto: el historial sigue', async () => {
    const w = await world();
    const me = await account();
    const o = await purchase(w, me.id);
    const reason = async () => {
      const link = await purchases.trackingLink(me.token, o.id);
      const detail = await purchases.detail(me.token, o.id);
      expect(detail.tracking.available).toBe(link.available);
      return link.available ? 'OK' : link.reason;
    };
    expect(await reason()).toBe('STORE_UNAVAILABLE');
    const sub = await subdomain(w);
    expect(await purchases.trackingLink(me.token, o.id)).toEqual({
      available: true,
      subdomain: sub,
      url: `https://${sub}.flikker.uy/pedido/${trackingToken(o.id, 1)}`,
    });
    const set = (data: Record<string, unknown>) =>
      prisma.commerceOrder.update({ where: { id: o.id }, data });
    await set({ trackingTokenExpiresAt: new Date(Date.now() - 1000) });
    expect(await reason()).toBe('EXPIRED');
    await set({ trackingTokenExpiresAt: null, trackingTokenVersion: 2 });
    expect(await reason()).toBe('REVOKED');
    await set({ trackingTokenHash: null });
    expect(await reason()).toBe('NO_LINK');
    const env = { ...process.env };
    try {
      delete process.env.COMMERCE_TRACKING_SECRET;
      process.env.NODE_ENV = 'production';
      expect(await reason()).toBe('NOT_CONFIGURED');
    } finally {
      process.env.NODE_ENV = env.NODE_ENV;
      if (env.COMMERCE_TRACKING_SECRET)
        process.env.COMMERCE_TRACKING_SECRET = env.COMMERCE_TRACKING_SECRET;
    }
  });

  it('sin N+1: la cantidad de consultas de la lista no depende de cuántas compras hay', async () => {
    const me = await account();
    const ws = [await world(), await world(), await world()];
    const count = async () => {
      const spies = [
        jest.spyOn(prisma.commerceOrder, 'findMany'),
        jest.spyOn(prisma, '$queryRaw'),
      ];
      const r = await purchases.list(me.token);
      const n = spies.reduce((t, x) => t + x.mock.calls.length, 0);
      spies.forEach((x) => x.mockRestore());
      return [r.items.length, n];
    };
    await purchase(ws[0], me.id);
    expect(await count()).toEqual([1, 2]);
    for (let i = 0; i < 15; i++) await purchase(ws[i % 3], me.id);
    expect(await count()).toEqual([16, 2]);
  });
});
