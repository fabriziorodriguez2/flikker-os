/* eslint-disable @typescript-eslint/no-unsafe-return --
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
  BenefitType,
  CommerceLoyaltyCreditStatus as Status,
  CommerceOrderStatus,
  CommercePaymentStatus,
  CustomerSegment,
  ExperienceVersion,
  MembershipRole,
  RewardGoalStatus,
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
import { CustomerLoyaltyService } from '../../customers/loyalty/customer-loyalty.service';
import { CustomerOverviewService } from '../../customers/loyalty/customer-overview.service';
import { CustomersModule } from '../../customers/customers.module';
import {
  createTestBusiness,
  createTestMembership,
  createTestUser,
  makeTestSuffix,
} from '../../reviews/reviews.test-helpers';
import { RewardGoalOrchestratorService } from '../../reward-goals/reward-goal-orchestrator.service';
import { RewardGoalUnlockService } from '../../reward-goals/reward-goal-unlock.service';
import { CommerceModule } from '../commerce.module';
import { GEOCODER, type GeocoderProvider } from '../geo/geocoder';
import {
  COMMERCE_MAILER,
  SimulatedMailer,
} from '../notifications/commerce-mailer';
import { OrderOutboxProcessor } from '../notifications/order-outbox.processor';
import { recordOrderEvent, type OrderEventType } from '../orders/order-events';
import { OrdersModule } from '../orders/orders.module';
import {
  ONLINE_PAYMENT_PROVIDER,
  SimulatedPaymentProvider,
} from '../orders/payment-provider';
import { LocalObjectStorage } from '../storage/local-object-storage';
import { OBJECT_STORAGE } from '../storage/object-storage';
import { StorefrontModule } from '../storefront/storefront.module';
import { CommerceLoyaltyService } from './commerce-loyalty.service';

/**
 * C5.1 — Compras online como fuente de sellos de Flikker Pass, contra
 * Postgres real. Pedidos y clientes son de prueba en una base local; ningún
 * mensaje sale (mailer simulado, sin proveedor de WhatsApp configurado).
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

describe('Flikker Commerce — C5.1 compras online en Flikker Pass (integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let loyalty: CommerceLoyaltyService;
  let outbox: OrderOutboxProcessor;
  let unlock: RewardGoalUnlockService;
  let orchestrator: RewardGoalOrchestratorService;
  let customerList: CustomerLoyaltyService;
  let overview: CustomerOverviewService;
  let dir: string;
  const s = makeTestSuffix();
  const businesses: string[] = [];
  const users: string[] = [];
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'c51-'));
    const moduleRef = await Test.createTestingModule({
      imports: [
        PrismaModule,
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100_000 }]),
        CommerceModule,
        StorefrontModule,
        OrdersModule,
        CustomersModule,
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
    outbox = moduleRef.get(OrderOutboxProcessor);
    unlock = moduleRef.get(RewardGoalUnlockService);
    orchestrator = moduleRef.get(RewardGoalOrchestratorService);
    customerList = moduleRef.get(CustomerLoyaltyService);
    overview = moduleRef.get(CustomerOverviewService);
    // Base compartida con otras suites en paralelo: solo nuestros eventos.
    const processOnce = outbox.processOnce.bind(outbox);
    outbox.processOnce = (w, l, n) =>
      processOnce(w, l, n ?? new Date(), businesses);
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
    await prisma.commerceOrder.deleteMany({ where });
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
    const b = await createTestBusiness(prisma, `c51-${label}`);
    await prisma.business.update({
      where: { id: b.id },
      data: { experienceVersion: ExperienceVersion.CHECKIN_V2, timezone: TZ },
    });
    businesses.push(b.id);
    const u = await createTestUser(prisma, `c51-${label}-o`);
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

  /** Emite un evento por el mismo camino que las transiciones reales (outbox). */
  async function emit(orderId: string, type: OrderEventType) {
    await prisma.$transaction(async (tx) => {
      const o = await tx.commerceOrder.findUniqueOrThrow({
        where: { id: orderId },
      });
      await recordOrderEvent(tx, o, { type, actorType: 'STAFF' });
    });
  }

  async function drain() {
    for (let i = 0; i < 5; i++) {
      const r = await outbox.processOnce();
      if (r.claimed === 0) return;
    }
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

  const credit = (orderId: string) =>
    prisma.commerceLoyaltyCredit.findUniqueOrThrow({
      where: { orderId },
      include: { entries: { orderBy: { createdAt: 'asc' } } },
    });

  async function progress(w: World) {
    const view = await orchestrator.currentView(w.biz, w.customerId);
    return view.goal;
  }

  // ── Acreditación ────────────────────────────────────────────────────────

  it('una compra completada y pagada de un cliente verificado suma un sello (por el outbox)', async () => {
    const w = await world();
    const o = await order(w);
    await emit(o.id, 'order_completed');
    await drain();

    const c = await credit(o.id);
    expect(c).toMatchObject({
      status: Status.CREDITED,
      reason: 'ELIGIBLE',
      customerId: w.customerId,
      localDay: localDayKey(o.completedAt!, TZ),
      idempotencyKey: `commerce_order_reward:${o.id}`,
    });
    expect(c.eligibleAmount?.toFixed(2)).toBe('500.00');
    expect(c.entries.map((e) => [e.type, e.delta])).toEqual([['CREDITED', 1]]);
    expect(await progress(w)).toMatchObject({
      progressVisits: 1,
      visitProgress: 0,
      commerceStamps: 1,
    });
    // Nunca una visita ficticia.
    expect(await prisma.visit.count({ where: { businessId: w.biz } })).toBe(0);
  });

  it('sin completar o sin cobrar queda pendiente y suma recién cuando se completa y cobra (cualquier orden de eventos)', async () => {
    const w = await world();
    const o = await order(w, {
      status: 'PICKED_UP',
      paymentStatus: 'PENDING',
    });
    await emit(o.id, 'payment_confirmed');
    await drain();
    expect(await credit(o.id)).toMatchObject({
      status: Status.PENDING,
      reason: 'NOT_COMPLETED',
    });
    expect((await progress(w))?.progressVisits).toBe(0);

    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: {
        status: 'COMPLETED',
        paymentStatus: 'PAID',
        completedAt: middayDaysAgo(1),
      },
    });
    await emit(o.id, 'order_completed');
    await drain();
    const c = await credit(o.id);
    expect(c.status).toBe(Status.CREDITED);
    expect(c.entries.map((e) => e.type)).toEqual(['EVALUATED', 'CREDITED']);
    expect((await progress(w))?.progressVisits).toBe(1);
  });

  it.each([
    ['sin Flikker Pass', { pass: false }, {}, 'PASS_INACTIVE'],
    [
      'con la opción desactivada',
      { stamps: false },
      {},
      'ONLINE_STAMPS_DISABLED',
    ],
    ['debajo del mínimo', { minAmount: '600.00' }, {}, 'BELOW_MINIMUM'],
    ['pedido de demostración', {}, { test: true }, 'TEST_ORDER'],
    [
      'pedido cancelado',
      {},
      { status: 'CANCELLED', paymentStatus: 'VOIDED' },
      'ORDER_CLOSED',
    ],
  ] as const)(
    '%s: no suma y queda registrado el motivo',
    async (_label, worldOpts, orderOpts, reason) => {
      const w = await world(worldOpts);
      const o = await order(w, orderOpts as never);
      await emit(o.id, 'order_completed');
      await drain();
      const c = await credit(o.id);
      expect(c).toMatchObject({ status: Status.NOT_ELIGIBLE, reason });
      expect(c.entries.map((e) => [e.type, e.delta])).toEqual([
        ['EVALUATED', 0],
      ]);
      expect((await progress(w))?.progressVisits ?? 0).toBe(0);
    },
  );

  it('compra de invitado: no suma; si después se vincula un cliente verificado dentro de 30 días, suma una vez', async () => {
    const w = await world();
    const o = await order(w, { guest: true });
    await emit(o.id, 'order_completed');
    await drain();
    expect(await credit(o.id)).toMatchObject({
      status: Status.PENDING,
      reason: 'GUEST_ORDER',
      customerId: null,
    });

    // C5.4 lo hará con un reclamo verificado; acá se simula el vínculo.
    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { customerId: w.customerId, buyerLinkedAt: new Date() },
    });
    await loyalty.reconcileOrder(o.id, 'test:claim');
    await loyalty.reconcileOrder(o.id, 'test:claim');
    const c = await credit(o.id);
    expect(c.status).toBe(Status.CREDITED);
    expect(c.entries.filter((e) => e.type === 'CREDITED')).toHaveLength(1);
  });

  it('compra de invitado vinculada después del plazo de 30 días: no suma retroactivamente', async () => {
    const w = await world();
    const o = await order(w, { guest: true, completedAt: middayDaysAgo(40) });
    await loyalty.reconcileOrder(o.id, 'test');
    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { customerId: w.customerId, buyerLinkedAt: new Date() },
    });
    await loyalty.reconcileOrder(o.id, 'test:claim');
    expect(await credit(o.id)).toMatchObject({
      status: Status.NOT_ELIGIBLE,
      reason: 'CLAIM_WINDOW_EXPIRED',
    });
  });

  // ── Idempotencia ────────────────────────────────────────────────────────

  it('eventos duplicados (completado dos veces + cobro) acreditan una sola vez', async () => {
    const w = await world();
    const o = await order(w);
    await emit(o.id, 'order_completed');
    await emit(o.id, 'order_completed');
    await emit(o.id, 'payment_confirmed');
    await drain();
    const c = await credit(o.id);
    expect(c.entries.map((e) => e.type)).toEqual(['CREDITED']);
    expect((await progress(w))?.progressVisits).toBe(1);
  });

  it('seis workers concurrentes con la misma compra: un crédito, un movimiento', async () => {
    const w = await world();
    const o = await order(w);
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        loyalty.reconcileOrder(o.id, `test:worker-${i}`),
      ),
    );
    const c = await credit(o.id);
    expect(c.entries.map((e) => e.type)).toEqual(['CREDITED']);
    expect(
      await prisma.commerceLoyaltyCredit.count({ where: { orderId: o.id } }),
    ).toBe(1);
    expect((await progress(w))?.progressVisits).toBe(1);
  });

  // ── Visita y compra el mismo día (O2) ───────────────────────────────────

  it('caso obligatorio: check-in, compra el mismo día, un solo sello; reembolso: conserva el sello de la visita', async () => {
    const w = await world();
    const day = middayDaysAgo(3);
    await visit(w, day); // 1. check-in
    const o = await order(w, {
      completedAt: new Date(day.getTime() + 2 * HOUR),
    }); // 2-3.
    await emit(o.id, 'order_completed');
    await drain();
    expect(await progress(w)).toMatchObject({
      progressVisits: 1, // 4. un único sello
      visitProgress: 1,
      commerceStamps: 0,
    });
    expect((await credit(o.id)).status).toBe(Status.CREDITED);

    // 5. Reembolso (pendiente → confirmado).
    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { paymentStatus: 'REFUND_PENDING' },
    });
    await emit(o.id, 'refund_required');
    await drain();
    expect((await credit(o.id)).status).toBe(Status.CREDITED);
    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { paymentStatus: 'REFUNDED' },
    });
    await emit(o.id, 'refund_completed');
    await drain();
    const c = await credit(o.id);
    expect(c).toMatchObject({
      status: Status.REVERSED,
      reason: 'FULL_REFUND',
      reviewStatus: null, // la visita sigue en pie: no hay nada que revisar
    });
    expect(c.entries.map((e) => [e.type, e.delta])).toEqual([
      ['CREDITED', 1],
      ['REVERSED', -1],
    ]);
    // 6. Conserva el sello de la visita.
    expect(await progress(w)).toMatchObject({
      progressVisits: 1,
      visitProgress: 1,
      commerceStamps: 0,
    });
  });

  it('orden inverso: compra primero y check-in después el mismo día, también un solo sello', async () => {
    const w = await world();
    const day = middayDaysAgo(3);
    const o = await order(w, { completedAt: day });
    await emit(o.id, 'order_completed');
    await drain();
    expect((await progress(w))?.progressVisits).toBe(1);

    await visit(w, new Date(day.getTime() + 3 * HOUR));
    expect(await progress(w)).toMatchObject({
      progressVisits: 1,
      visitProgress: 1,
      commerceStamps: 0,
    });
  });

  it('dos compras el mismo día suman un sello; devolver una conserva el sello de la otra', async () => {
    const w = await world();
    const day = middayDaysAgo(4);
    const a = await order(w, { completedAt: day });
    const b = await order(w, { completedAt: new Date(day.getTime() + HOUR) });
    await loyalty.reconcileOrder(a.id, 'test');
    await loyalty.reconcileOrder(b.id, 'test');
    expect((await progress(w))?.progressVisits).toBe(1);

    await prisma.commerceOrder.update({
      where: { id: a.id },
      data: { paymentStatus: 'REFUNDED' },
    });
    await loyalty.reconcileOrder(a.id, 'test:refund');
    expect((await credit(a.id)).status).toBe(Status.REVERSED);
    expect((await credit(a.id)).reviewStatus).toBeNull();
    expect((await progress(w))?.progressVisits).toBe(1);
  });

  it('una visita y una compra en días distintos suman dos sellos', async () => {
    const w = await world();
    await visit(w, middayDaysAgo(5));
    const o = await order(w, { completedAt: middayDaysAgo(4) });
    await loyalty.reconcileOrder(o.id, 'test');
    expect(await progress(w)).toMatchObject({
      progressVisits: 2,
      visitProgress: 1,
      commerceStamps: 1,
    });
  });

  // ── Reembolsos ──────────────────────────────────────────────────────────

  it('reembolso sin otra operación: pendiente conserva el sello; confirmado lo revierte; eventos repetidos no duplican movimientos', async () => {
    const w = await world();
    const o = await order(w);
    await emit(o.id, 'order_completed');
    await drain();
    expect((await progress(w))?.progressVisits).toBe(1);

    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { paymentStatus: 'REFUND_PENDING' },
    });
    await emit(o.id, 'refund_required');
    await emit(o.id, 'refund_required');
    await drain();
    expect((await credit(o.id)).status).toBe(Status.CREDITED);
    expect((await progress(w))?.progressVisits).toBe(1);
    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { paymentStatus: 'REFUNDED' },
    });
    await emit(o.id, 'refund_completed');
    await emit(o.id, 'refund_completed');
    await drain();

    const c = await credit(o.id);
    expect(c.status).toBe(Status.REVERSED);
    expect(c.entries.map((e) => [e.type, e.delta])).toEqual([
      ['CREDITED', 1],
      ['REVERSED', -1],
    ]);
    expect((await progress(w))?.progressVisits).toBe(0);
  });

  it('reembolso confirmado antes de procesar el completado (eventos desordenados): nunca suma', async () => {
    const w = await world();
    const o = await order(w, { paymentStatus: 'REFUNDED' });
    await emit(o.id, 'refund_completed');
    await emit(o.id, 'order_completed');
    await drain();
    expect(await credit(o.id)).toMatchObject({
      status: Status.NOT_ELIGIBLE,
      reason: 'REFUNDED_BEFORE_CREDIT',
    });
    expect((await progress(w))?.progressVisits).toBe(0);
  });

  it('devolución parcial: conserva el sello mientras el importe siga sobre el mínimo; debajo, lo revierte', async () => {
    const w = await world({ minAmount: '300.00' });
    const o = await order(w, { subtotal: '500.00' });
    await loyalty.reconcileOrder(o.id, 'test');
    expect((await credit(o.id)).minAmountApplied?.toFixed(2)).toBe('300.00');

    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { refundedAmount: '100.00' },
    });
    await loyalty.reconcileOrder(o.id, 'test:partial');
    await loyalty.reconcileOrder(o.id, 'test:partial'); // repetido: sin otro ajuste
    let c = await credit(o.id);
    expect(c.status).toBe(Status.CREDITED);
    expect(c.eligibleAmount?.toFixed(2)).toBe('400.00');
    expect(c.entries.map((e) => [e.type, e.reason])).toEqual([
      ['CREDITED', 'ELIGIBLE'],
      ['ADJUSTED', 'PARTIAL_REFUND_KEPT'],
    ]);
    expect((await progress(w))?.progressVisits).toBe(1);

    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { refundedAmount: '300.00' },
    });
    await loyalty.reconcileOrder(o.id, 'test:partial-2');
    c = await credit(o.id);
    expect(c).toMatchObject({
      status: Status.REVERSED,
      reason: 'PARTIAL_REFUND_BELOW_MINIMUM',
    });
    expect(c.eligibleAmount?.toFixed(2)).toBe('200.00');
    expect((await progress(w))?.progressVisits).toBe(0);
  });

  it('premio desbloqueado por la compra y después reembolsada: el premio queda y se abre una incidencia', async () => {
    const w = await world({ target: 1 });
    const o = await order(w);
    await emit(o.id, 'order_completed');
    await drain();
    const goal = await prisma.customerRewardGoal.findUniqueOrThrow({
      where: { id: w.goalId! },
      include: { benefitParticipation: true },
    });
    expect(goal.status).toBe(RewardGoalStatus.UNLOCKED);
    expect(goal.benefitParticipation?.redemptionCode).toBeTruthy();

    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { paymentStatus: 'REFUNDED' },
    });
    await emit(o.id, 'refund_completed');
    await drain();
    const c = await credit(o.id);
    expect(c).toMatchObject({
      status: Status.REVERSED,
      reviewStatus: 'OPEN',
      reviewReason: 'REWARD_ALREADY_UNLOCKED',
      reviewRewardGoalId: w.goalId,
    });
    expect(c.entries.map((e) => e.type)).toEqual([
      'CREDITED',
      'REVERSED',
      'REVIEW_OPENED',
    ]);
    // El premio NO se anuló.
    const after = await prisma.customerRewardGoal.findUniqueOrThrow({
      where: { id: w.goalId! },
      include: { benefitParticipation: true },
    });
    expect(after.status).toBe(RewardGoalStatus.UNLOCKED);
    expect(after.benefitParticipation?.id).toBe(goal.benefitParticipation?.id);

    // El panel la ve y la cierra (auditado); cerrarla no toca el premio.
    const view = await http().get('/commerce/loyalty').set(w.h).expect(200);
    expect(view.body.reviews).toHaveLength(1);
    expect(view.body.reviews[0]).toMatchObject({
      id: c.id,
      reason: 'REWARD_ALREADY_UNLOCKED',
    });
    await http()
      .post(`/commerce/loyalty/reviews/${c.id}/resolve`)
      .set(w.h)
      .send({ note: 'Lo hablé con el cliente' })
      .expect(200);
    await http()
      .post(`/commerce/loyalty/reviews/${c.id}/resolve`)
      .set(w.h)
      .send({})
      .expect(200);
    const resolved = await credit(o.id);
    expect(resolved.reviewStatus).toBe('RESOLVED');
    expect(
      resolved.entries.filter((e) => e.type === 'REVIEW_RESOLVED'),
    ).toHaveLength(1);
    expect(
      await prisma.auditLog.count({
        where: {
          businessId: w.biz,
          action: 'commerce.loyalty.review_resolved',
        },
      }),
    ).toBe(2);
    expect(
      (
        await prisma.customerRewardGoal.findUniqueOrThrow({
          where: { id: w.goalId! },
        })
      ).status,
    ).toBe(RewardGoalStatus.UNLOCKED);
  });

  it('premio ya canjeado y después reembolsada la compra: incidencia REWARD_ALREADY_REDEEMED', async () => {
    const w = await world({ target: 1 });
    const o = await order(w);
    await loyalty.reconcileOrder(o.id, 'test');
    const goal = await prisma.customerRewardGoal.findUniqueOrThrow({
      where: { id: w.goalId! },
    });
    await prisma.benefitParticipation.update({
      where: { id: goal.benefitParticipationId! },
      data: { redeemedAt: new Date() },
    });
    await prisma.customerRewardGoal.update({
      where: { id: goal.id },
      data: { status: RewardGoalStatus.REDEEMED, redeemedAt: new Date() },
    });
    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { paymentStatus: 'REFUNDED' },
    });
    await loyalty.reconcileOrder(o.id, 'test:refund');
    expect(await credit(o.id)).toMatchObject({
      status: Status.REVERSED,
      reviewStatus: 'OPEN',
      reviewReason: 'REWARD_ALREADY_REDEEMED',
    });
  });

  // ── Recorrido real del panel ────────────────────────────────────────────

  it('flujo real: cobro en efectivo → completar → sello; devolución aceptada → lo conserva; devolución hecha → revierte una vez', async () => {
    const w = await world();
    const o = await order(w, {
      status: 'PICKED_UP',
      paymentStatus: 'PENDING',
    });
    await http()
      .post(`/commerce/orders/${o.id}/payment/cash`)
      .set(w.h)
      .expect(200);
    const fresh = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: o.id },
    });
    await http()
      .post(`/commerce/orders/${o.id}/actions`)
      .set(w.h)
      .send({ action: 'COMPLETE', version: fresh.version })
      .expect(200);
    await drain();
    expect((await credit(o.id)).status).toBe(Status.CREDITED);
    expect((await progress(w))?.progressVisits).toBe(1);

    const req = await prisma.commerceOrderRequest.create({
      data: {
        orderId: o.id,
        businessId: w.biz,
        type: 'RETURN',
        receiptNumber: `R-${randomBytes(4).toString('hex')}`,
      },
    });
    const v2 = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: o.id },
    });
    await http()
      .post(`/commerce/orders/${o.id}/requests/${req.id}/decision`)
      .set(w.h)
      .send({ decision: 'ACCEPT', version: v2.version })
      .expect(200);
    await drain();
    // Devolución aceptada = pendiente: el sello se conserva hasta confirmarla.
    expect((await credit(o.id)).status).toBe(Status.CREDITED);
    expect((await progress(w))?.progressVisits).toBe(1);

    const v3 = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: o.id },
    });
    await http()
      .post(`/commerce/orders/${o.id}/payment/refunded`)
      .set(w.h)
      .send({ version: v3.version })
      .expect(200);
    await drain();
    const c = await credit(o.id);
    // `payment_confirmed` y `order_completed` se procesan juntos: como la regla
    // relee el pedido (ya completado), el primero en llegar acredita y el
    // segundo no agrega nada.
    expect(c.entries.map((e) => [e.type, e.delta])).toEqual([
      ['CREDITED', 1],
      ['REVERSED', -1],
    ]);
    expect((await progress(w))?.progressVisits).toBe(0);
  });

  // ── Cierre de integridad de C5.1 ─────────────────────────────────────────

  it('devolución pendiente que se cancela (vuelve a cobrado): el cliente conserva el sello', async () => {
    const w = await world();
    const o = await order(w);
    await loyalty.reconcileOrder(o.id, 'test');
    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { paymentStatus: 'REFUND_PENDING' },
    });
    await emit(o.id, 'refund_required');
    await drain();
    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { paymentStatus: 'PAID' },
    });
    await emit(o.id, 'payment_confirmed');
    await drain();
    const c = await credit(o.id);
    expect(c.status).toBe(Status.CREDITED);
    expect(c.entries.map((e) => e.type)).toEqual(['CREDITED']);
    expect((await progress(w))?.progressVisits).toBe(1);
  });

  it('devolución pendiente ANTES de acreditar: queda pendiente; si se cancela, acredita; si se confirma, no', async () => {
    const w = await world();
    const a = await order(w, { paymentStatus: 'REFUND_PENDING' });
    await loyalty.reconcileOrder(a.id, 'test');
    expect(await credit(a.id)).toMatchObject({
      status: Status.PENDING,
      reason: 'REFUND_PENDING',
    });
    await prisma.commerceOrder.update({
      where: { id: a.id },
      data: { paymentStatus: 'PAID' },
    });
    await loyalty.reconcileOrder(a.id, 'test:refund-cancelled');
    expect((await credit(a.id)).status).toBe(Status.CREDITED);

    const b = await order(w, {
      paymentStatus: 'REFUND_PENDING',
      completedAt: middayDaysAgo(6),
    });
    await loyalty.reconcileOrder(b.id, 'test');
    await prisma.commerceOrder.update({
      where: { id: b.id },
      data: { paymentStatus: 'REFUNDED' },
    });
    await loyalty.reconcileOrder(b.id, 'test:refund-confirmed');
    expect(await credit(b.id)).toMatchObject({
      status: Status.NOT_ELIGIBLE,
      reason: 'REFUNDED_BEFORE_CREDIT',
    });
  });

  it('evento retrasado: una compra con identidad desde el principio suma aunque el worker la procese 40 días después', async () => {
    const w = await world();
    const completedAt = middayDaysAgo(40);
    // La tarjeta ya existía cuando se compró.
    await prisma.customerRewardGoal.update({
      where: { id: w.goalId! },
      data: { activatedAt: middayDaysAgo(60) },
    });
    const o = await order(w, { completedAt });
    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { buyerLinkedAt: new Date(completedAt.getTime() - 2 * HOUR) },
    });
    await emit(o.id, 'order_completed');
    await drain();
    expect(await credit(o.id)).toMatchObject({
      status: Status.CREDITED,
      reason: 'ELIGIBLE',
    });
    expect((await progress(w))?.progressVisits).toBe(1);
  });

  it('caída entre el crédito y el desbloqueo: el worker lo completa después, una sola vez y sin premios duplicados', async () => {
    const w = await world({ target: 1 });
    const o = await order(w);
    const spy = jest
      .spyOn(orchestrator, 'afterCommerceCredit')
      .mockRejectedValueOnce(new Error('proceso caído'));
    await expect(loyalty.reconcileOrder(o.id, 'test')).rejects.toThrow(
      'proceso caído',
    );
    spy.mockRestore();
    const pending = await credit(o.id);
    expect(pending.status).toBe(Status.CREDITED);
    expect(pending.unlockEvaluatedAt).toBeNull();
    expect(
      (
        await prisma.customerRewardGoal.findUniqueOrThrow({
          where: { id: w.goalId! },
        })
      ).status,
    ).toBe(RewardGoalStatus.ACTIVE);

    // Dos recuperaciones a la vez (dos instancias del worker) + una tardía.
    await Promise.all([
      loyalty.recoverPendingUnlocks({ graceMs: 0, businessIds: [w.biz] }),
      loyalty.recoverPendingUnlocks({ graceMs: 0, businessIds: [w.biz] }),
    ]);
    await loyalty.recoverPendingUnlocks({ graceMs: 0, businessIds: [w.biz] });
    expect((await credit(o.id)).unlockEvaluatedAt).not.toBeNull();
    const goal = await prisma.customerRewardGoal.findUniqueOrThrow({
      where: { id: w.goalId! },
    });
    expect(goal.status).toBe(RewardGoalStatus.UNLOCKED);
    expect(
      await prisma.benefitParticipation.count({
        where: { businessId: w.biz, customerId: w.customerId },
      }),
    ).toBe(1);
    // Un evento repetido tampoco vuelve a evaluar.
    await loyalty.reconcileOrder(o.id, 'test:again');
    expect(
      await prisma.benefitParticipation.count({
        where: { businessId: w.biz, customerId: w.customerId },
      }),
    ).toBe(1);
  });

  it('configuración histórica: rigen las reglas del momento de completar, no las del momento en que se procesa', async () => {
    // A: completada con sellos activos y mínimo 300; después el dueño apaga
    // los sellos y sube el mínimo antes de que el worker procese.
    const a = await world({ minAmount: '300.00' });
    const oa = await order(a, { status: 'PICKED_UP' });
    await http()
      .post(`/commerce/orders/${oa.id}/actions`)
      .set(a.h)
      .send({ action: 'COMPLETE', version: oa.version })
      .expect(200);
    await prisma.commerceStore.update({
      where: { id: a.storeId },
      data: { loyaltyStampsEnabled: false, loyaltyMinAmount: '900.00' },
    });
    await drain();
    expect(await credit(oa.id)).toMatchObject({
      status: Status.CREDITED,
      reason: 'ELIGIBLE',
    });
    expect((await credit(oa.id)).minAmountApplied?.toFixed(2)).toBe('300.00');

    // B: completada con sellos apagados; activarlos después no la acredita.
    const b = await world({ stamps: false });
    const ob = await order(b, { status: 'PICKED_UP' });
    await http()
      .post(`/commerce/orders/${ob.id}/actions`)
      .set(b.h)
      .send({ action: 'COMPLETE', version: ob.version })
      .expect(200);
    await prisma.commerceStore.update({
      where: { id: b.storeId },
      data: { loyaltyStampsEnabled: true },
    });
    await drain();
    expect(await credit(ob.id)).toMatchObject({
      status: Status.NOT_ELIGIBLE,
      reason: 'ONLINE_STAMPS_DISABLED',
    });
    const snap = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: ob.id },
    });
    expect(snap.loyaltySnapshot).toMatchObject({
      v: 1,
      stampsEnabled: false,
      passActive: true,
    });
  });

  // ── Aislamiento y panel ─────────────────────────────────────────────────

  it('aislamiento entre comercios: la compra de A no mueve la tarjeta de B, y B no lee ni cierra lo de A', async () => {
    const a = await world({ target: 1 });
    const b = await world();
    const o = await order(a);
    await loyalty.reconcileOrder(o.id, 'test');
    await prisma.commerceOrder.update({
      where: { id: o.id },
      data: { paymentStatus: 'REFUNDED' },
    });
    await loyalty.reconcileOrder(o.id, 'test:refund');
    const c = await credit(o.id);
    expect(c.reviewStatus).toBe('OPEN');

    expect((await progress(b))?.progressVisits).toBe(0);
    const res = await http()
      .get(`/commerce/loyalty/orders/${o.id}`)
      .set(b.h)
      .expect(200);
    expect(res.body.credit).toBeNull();
    await http()
      .post(`/commerce/loyalty/reviews/${c.id}/resolve`)
      .set(b.h)
      .send({})
      .expect(404);
    const view = await http().get('/commerce/loyalty').set(b.h).expect(200);
    expect(view.body.reviews).toEqual([]);
    expect((await credit(o.id)).reviewStatus).toBe('OPEN');
  });

  it('configuración: no se activa sin Flikker Pass; solo dueño o admin la cambian; queda auditado', async () => {
    const w = await world({ pass: false, stamps: false });
    const denied = await http()
      .patch('/commerce/loyalty/settings')
      .set(w.h)
      .send({ stampsEnabled: true, minAmount: null })
      .expect(409);
    expect(denied.body.code).toBe('PASS_INACTIVE');

    await prisma.retentionSettings.update({
      where: { businessId: w.biz },
      data: { rewardGoalsEnabled: true },
    });
    const ok = await http()
      .patch('/commerce/loyalty/settings')
      .set(w.h)
      .send({ stampsEnabled: true, minAmount: '250.50' })
      .expect(200);
    expect(ok.body.store).toEqual({
      stampsEnabled: true,
      minAmount: '250.50',
      currency: 'UYU',
    });
    expect(ok.body.pass).toEqual({ active: true, rewardName: 'Café gratis' });
    await http()
      .patch('/commerce/loyalty/settings')
      .set(w.h)
      .send({ stampsEnabled: true, minAmount: '-1' })
      .expect(400);

    const op = await createTestUser(prisma, `c51-${s}-op`);
    users.push(op.id);
    await createTestMembership(prisma, op.id, w.biz, MembershipRole.OPERATOR);
    const opH = { 'x-test-user-id': op.id, 'x-business-id': w.biz };
    await http()
      .patch('/commerce/loyalty/settings')
      .set(opH)
      .send({ stampsEnabled: false, minAmount: null })
      .expect(403);
    await http().get('/commerce/loyalty').set(opH).expect(200);
    expect(
      await prisma.auditLog.count({
        where: {
          businessId: w.biz,
          action: 'commerce.loyalty.settings_updated',
        },
      }),
    ).toBe(1);
  });

  it('el registro de movimientos es append-only: la base rechaza editarlo', async () => {
    const w = await world();
    const o = await order(w);
    await loyalty.reconcileOrder(o.id, 'test');
    const [entry] = (await credit(o.id)).entries;
    await expect(
      prisma.commerceLoyaltyEntry.update({
        where: { id: entry.id },
        data: { delta: 0 },
      }),
    ).rejects.toThrow(/append-only/);
  });

  // ── Cálculo unificado ───────────────────────────────────────────────────

  it('los cuatro lugares que muestran sellos coinciden: desbloqueo, vista del cliente, lista y detalle del panel', async () => {
    const w = await world({ target: 10 });
    // 2 visitas en días distintos, 1 sello bonus por feedback, 2 compras
    // (una el mismo día que una visita, otra en un día propio).
    const v1 = await visit(w, middayDaysAgo(6));
    await visit(w, middayDaysAgo(5));
    const feedback = await prisma.checkinFeedback.create({
      data: {
        businessId: w.biz,
        customerId: w.customerId,
        visitId: v1.id,
        score: 5,
      },
    });
    await prisma.rewardGoalBonusStamp.create({
      data: {
        businessId: w.biz,
        customerId: w.customerId,
        rewardGoalId: w.goalId!,
        feedbackId: feedback.id,
      },
    });
    const same = await order(w, {
      completedAt: new Date(middayDaysAgo(6).getTime() + HOUR),
    });
    const own = await order(w, { completedAt: middayDaysAgo(3) });
    await loyalty.reconcileOrder(same.id, 'test');
    await loyalty.reconcileOrder(own.id, 'test');

    const expected = {
      progressVisits: 4,
      visitProgress: 2,
      bonusStamps: 1,
      commerceStamps: 1,
    };
    const fromUnlock = await unlock.evaluateUnlock(w.biz, w.customerId);
    expect(fromUnlock).toMatchObject({ status: 'in_progress', ...expected });
    expect(await progress(w)).toMatchObject(expected);
    const list = await customerList.list(w.biz, { limit: 100 });
    const row = list.data.find((r) => r.id === w.customerId);
    expect(row?.card?.progressVisits).toBe(expected.progressVisits);
    const detail = await overview.overview(w.biz, w.customerId);
    expect(detail.currentCard).toMatchObject({
      state: 'en_progreso',
      ...expected,
    });
  });
});
