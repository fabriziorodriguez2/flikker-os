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
  CustomerSegment,
  ExperienceVersion,
  MembershipRole,
} from '@prisma/client';
import { randomBytes } from 'crypto';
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
import { FlikkerAccountVerificationsRepository } from '../../flikker-account/flikker-account-verifications.repository';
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
import { OrderOutboxProcessor } from '../notifications/order-outbox.processor';
import { recordOrderEvent } from '../orders/order-events';
import { OrderPlacementService } from '../orders/order-placement.service';
import type { PlaceOrderDto } from '../orders/orders.dto';
import { OrdersModule } from '../orders/orders.module';
import {
  ONLINE_PAYMENT_PROVIDER,
  SimulatedPaymentProvider,
} from '../orders/payment-provider';
import { LocalObjectStorage } from '../storage/local-object-storage';
import { OBJECT_STORAGE } from '../storage/object-storage';
import { StorefrontCheckoutService } from '../storefront/checkout.service';
import { BUSINESS_FIELDS } from '../storefront/storefront.service';
import { StorefrontModule } from '../storefront/storefront.module';
import { BuyerAuthService } from './buyer-auth.service';
import { hashBuyerToken } from './buyer-identity';
import {
  BUYER_OTP_SENDER,
  buyerOtpModeFromEnv,
  SimulatedBuyerOtpSender,
} from './buyer-otp.sender';
import { CommerceBuyerModule } from './commerce-buyer.module';

/**
 * C5.2 — Login del comprador en la tienda (OTP simulado) y vínculo del pedido
 * con el cliente verificado, contra Postgres real. Ningún mensaje real: el
 * envío del código es el simulado en memoria; los avisos de pedidos usan el
 * mailer simulado.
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
const ALWAYS_OPEN = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [
    d,
    [{ open: '00:00', close: '24:00' }],
  ]),
);
type Body = Record<string, any>;
const TZ = 'America/Montevideo';
const ENV = { ...process.env };

describe('Flikker Commerce — C5.2 login de comprador y pedido vinculado (integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let auth: BuyerAuthService;
  let sender: SimulatedBuyerOtpSender;
  let placement: OrderPlacementService;
  let checkout: StorefrontCheckoutService;
  let outbox: OrderOutboxProcessor;
  let verifications: FlikkerAccountVerificationsRepository;
  let orchestrator: RewardGoalOrchestratorService;
  let dir: string;
  const s = makeTestSuffix();
  const businesses: string[] = [];
  const users: string[] = [];
  const phones: string[] = [];
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    process.env.COMMERCE_LOCAL_PUBLIC_CART = '1';
    process.env.COMMERCE_BUYER_OTP_MODE = 'simulated';
    dir = mkdtempSync(join(tmpdir(), 'c52-'));
    const moduleRef = await Test.createTestingModule({
      imports: [
        PrismaModule,
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100_000 }]),
        CommerceModule,
        StorefrontModule,
        OrdersModule,
        CommerceBuyerModule,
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
    auth = moduleRef.get(BuyerAuthService);
    sender = moduleRef.get(BUYER_OTP_SENDER);
    placement = moduleRef.get(OrderPlacementService);
    checkout = moduleRef.get(StorefrontCheckoutService);
    outbox = moduleRef.get(OrderOutboxProcessor);
    verifications = moduleRef.get(FlikkerAccountVerificationsRepository);
    orchestrator = moduleRef.get(RewardGoalOrchestratorService);
    const processOnce = outbox.processOnce.bind(outbox);
    outbox.processOnce = (w, l, n) =>
      processOnce(w, l, n ?? new Date(), businesses);
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
    await prisma.commerceOrder.deleteMany({ where });
    await prisma.commerceBuyerSession.deleteMany({ where });
    await prisma.commerceProduct.deleteMany({ where });
    await prisma.commerceStoreAlert.deleteMany({ where });
    await prisma.commerceIdempotencyKey.deleteMany({ where });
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
    await prisma.commerceStore.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.membership.deleteMany({ where });
    await prisma.flikkerAccountVerification.deleteMany({
      where: { phoneE164: { in: phones } },
    });
    await prisma.flikkerAccount.deleteMany({
      where: { phoneE164: { in: phones } },
    });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    process.env.COMMERCE_LOCAL_PUBLIC_CART = ENV.COMMERCE_LOCAL_PUBLIC_CART;
    process.env.COMMERCE_BUYER_OTP_MODE = ENV.COMMERCE_BUYER_OTP_MODE;
    if (ENV.COMMERCE_LOCAL_PUBLIC_CART === undefined)
      delete process.env.COMMERCE_LOCAL_PUBLIC_CART;
    if (ENV.COMMERCE_BUYER_OTP_MODE === undefined)
      delete process.env.COMMERCE_BUYER_OTP_MODE;
  });

  // ── Fixtures ────────────────────────────────────────────────────────────

  interface Ctx {
    biz: string;
    storeId: string;
    subdomain: string;
    productId: string;
    incentiveId: string;
    h: Record<string, string>;
  }
  let n = 0;
  async function store(opts: { stamps?: boolean } = {}): Promise<Ctx> {
    const label = `${++n}`;
    const b = await createTestBusiness(prisma, `c52-${s}-${label}`);
    await prisma.business.update({
      where: { id: b.id },
      data: { experienceVersion: ExperienceVersion.CHECKIN_V2, timezone: TZ },
    });
    businesses.push(b.id);
    const u = await createTestUser(prisma, `c52-${s}-${label}-o`);
    users.push(u.id);
    await createTestMembership(prisma, u.id, b.id, MembershipRole.OWNER);
    const h = { 'x-test-user-id': u.id, 'x-business-id': b.id };
    await http().post('/commerce/enable').set(h).expect(200);
    const subdomain = `b${s
      .replace(/[^a-z0-9]/gi, '')
      .toLowerCase()
      .slice(-8)}${label}`;
    const row = await prisma.commerceStore.update({
      where: { businessId: b.id },
      data: {
        subdomain,
        status: 'ACTIVE',
        publicName: `Tienda ${label}`,
        pickupEnabled: true,
        deliveryEnabled: false,
        phone: '+59829001234',
        addressLine: 'Avenida Brasil 2500',
        city: 'Montevideo',
        timezone: TZ,
        currency: 'UYU',
        prepTimeMinutes: 20,
        orderHours: ALWAYS_OPEN,
        paymentMethods: { pickup: ['CASH_ON_PICKUP'], delivery: [] },
        loyaltyStampsEnabled: opts.stamps ?? true,
      },
    });
    const product = await prisma.commerceProduct.create({
      data: {
        businessId: b.id,
        storeId: row.id,
        name: 'Café',
        slug: `cafe-${randomBytes(3).toString('hex')}`,
        price: '400.00',
        currency: 'UYU',
        status: 'ACTIVE',
        firstActivatedAt: new Date(),
      },
    });
    await prisma.retentionSettings.create({
      data: { businessId: b.id, rewardGoalsEnabled: true },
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
    return {
      biz: b.id,
      storeId: row.id,
      subdomain,
      productId: product.id,
      incentiveId: incentive.id,
      h,
    };
  }

  let phoneN = 0;
  /** Celular local único → E.164. */
  function phone() {
    const local = `09${String(Date.now() % 10_000_000).padStart(7, '0')}`.slice(
      0,
      9,
    );
    const unique =
      `09${(Number(local.slice(2)) + ++phoneN) % 10_000_000}`.padEnd(9, '0');
    const e164 = `+598${unique.slice(1)}`;
    phones.push(e164);
    return { local: unique, e164 };
  }

  async function login(ctx: Ctx, p = phone()) {
    await auth.start(ctx.subdomain, p.local);
    const code = sender.lastCodeFor(p.e164);
    expect(code).toMatch(/^\d{6}$/);
    const res = await auth.confirm(ctx.subdomain, p.local, code!, 'jest');
    return { ...res, phone: p };
  }

  function body(contactPhone: string, name = 'Ana Pérez'): Body {
    return {
      lines: [{ key: '0', productId: '', quantity: 1 }],
      buyer: {
        name,
        phone: contactPhone,
        email: 'ana@ejemplo.com',
        orderedFor: 'SELF',
      },
      fulfillment: 'PICKUP',
      paymentMethod: 'CASH_ON_PICKUP',
    };
  }

  async function place(
    ctx: Ctx,
    b: Body,
    token?: string,
    mode: 'public' | 'preview' = 'public',
  ) {
    const row = await prisma.commerceStore.findUniqueOrThrow({
      where: { id: ctx.storeId },
      include: { business: { select: BUSINESS_FIELDS } },
    });
    const dto = {
      ...b,
      lines: b.lines.map((l: Body) => ({ ...l, productId: ctx.productId })),
    } as PlaceOrderDto;
    const q = await checkout.quote(row, dto, mode);
    return placement.place(
      row,
      { ...dto, acceptedQuoteHash: q.quoteHash },
      randomBytes(16).toString('hex'),
      mode,
      undefined,
      token,
    );
  }

  const step = async (ctx: Ctx, id: string, action: string) => {
    const o = await prisma.commerceOrder.findUniqueOrThrow({ where: { id } });
    await http()
      .post(`/commerce/orders/${id}/actions`)
      .set(ctx.h)
      .send({ action, version: o.version })
      .expect(200);
  };
  const drain = async () => {
    for (let i = 0; i < 6; i++) {
      const r = await outbox.processOnce();
      if (!r.claimed) return;
    }
  };

  // ── OTP ────────────────────────────────────────────────────────────────

  it('OTP correcto: emite una sesión de ESTA tienda (solo el hash en la base) y precarga el celular', async () => {
    const ctx = await store();
    const r = await login(ctx);
    expect(r.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.buyer).toMatchObject({
      phoneE164: r.phone.e164,
      phoneMasked: expect.stringMatching(/^\+598 9•• ••• \d{3}$/),
    });
    const row = await prisma.commerceBuyerSession.findUniqueOrThrow({
      where: { tokenHash: hashBuyerToken(r.token) },
    });
    expect(row).toMatchObject({ storeId: ctx.storeId, businessId: ctx.biz });
    expect(JSON.stringify(row)).not.toContain(r.token);
    // Nunca se crea la sesión global de Mi Flikker.
    expect(
      await prisma.flikkerAccountSession.count({
        where: { flikkerAccount: { phoneE164: r.phone.e164 } },
      }),
    ).toBe(0);
    expect(await auth.session(ctx.subdomain, r.token)).toMatchObject({
      authenticated: true,
    });
  });

  it('OTP incorrecto, vencido y reutilizado: siempre el mismo rechazo', async () => {
    const ctx = await store();
    const p = phone();
    await auth.start(ctx.subdomain, p.local);
    const code = sender.lastCodeFor(p.e164)!;
    const wrong = code === '000000' ? '111111' : '000000';
    await expect(
      auth.confirm(ctx.subdomain, p.local, wrong, null),
    ).rejects.toMatchObject({ response: { code: 'CODE_INVALID' } });
    // Vencido (11 min después).
    await expect(
      auth.confirm(
        ctx.subdomain,
        p.local,
        code,
        null,
        new Date(Date.now() + 11 * 60_000),
      ),
    ).rejects.toMatchObject({ response: { code: 'CODE_INVALID' } });
    // Correcto y después reutilizado.
    await auth.confirm(ctx.subdomain, p.local, code, null);
    await expect(
      auth.confirm(ctx.subdomain, p.local, code, null),
    ).rejects.toMatchObject({ response: { code: 'CODE_INVALID' } });
  });

  it('fuerza bruta: 5 intentos por código, también con 12 intentos en paralelo; después ni el correcto sirve', async () => {
    const ctx = await store();
    const p = phone();
    await auth.start(ctx.subdomain, p.local);
    const code = sender.lastCodeFor(p.e164)!;
    const guesses = Array.from({ length: 12 }, (_, i) =>
      String((Number(code) + i + 1) % 1_000_000).padStart(6, '0'),
    );
    await Promise.allSettled(
      guesses.map((g) => auth.confirm(ctx.subdomain, p.local, g, null)),
    );
    const row = await prisma.flikkerAccountVerification.findFirstOrThrow({
      where: { phoneE164: p.e164, storeId: ctx.storeId },
      orderBy: { createdAt: 'desc' },
    });
    expect(row.attempts).toBe(5);
    await expect(
      auth.confirm(ctx.subdomain, p.local, code, null),
    ).rejects.toMatchObject({ response: { code: 'CODE_INVALID' } });
  });

  it('dos confirmaciones simultáneas con el código correcto: una sola sesión', async () => {
    const ctx = await store();
    const p = phone();
    await auth.start(ctx.subdomain, p.local);
    const code = sender.lastCodeFor(p.e164)!;
    const results = await Promise.allSettled([
      auth.confirm(ctx.subdomain, p.local, code, null),
      auth.confirm(ctx.subdomain, p.local, code, null),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('códigos aislados: el de la tienda A no sirve en B ni en Mi Flikker, y el de Mi Flikker no sirve en la tienda', async () => {
    const a = await store();
    const b = await store();
    const p = phone();
    await auth.start(a.subdomain, p.local);
    const codeA = sender.lastCodeFor(p.e164)!;
    await expect(
      auth.confirm(b.subdomain, p.local, codeA, null),
    ).rejects.toMatchObject({ response: { code: 'CODE_INVALID' } });
    expect(await verifications.verify(p.e164, codeA)).toBe(false);

    const q = phone();
    const { code: miFlikkerCode } = await verifications.start(
      q.e164,
      new Date(Date.now() - 120_000),
    );
    await expect(
      auth.confirm(a.subdomain, q.local, miFlikkerCode!, null),
    ).rejects.toMatchObject({ response: { code: 'CODE_INVALID' } });
  });

  it('anti-enumeración y límites: misma respuesta para cualquier celular; límite silencioso por teléfono; por tienda, 429', async () => {
    const ctx = await store();
    const known = await login(ctx);
    const unknown = phone();
    const r1 = await auth.start(ctx.subdomain, unknown.local);
    const r2 = await auth.start(ctx.subdomain, known.phone.local);
    expect(Object.keys(r1)).toEqual(Object.keys(r2));
    expect(r1.sent).toBe(true);
    expect(r2.sent).toBe(true);

    // Por teléfono: 5 por hora; el 6.º responde igual pero no manda nada.
    const p = phone();
    for (let i = 0; i < 5; i++) {
      await prisma.flikkerAccountVerification.create({
        data: {
          phoneE164: p.e164,
          storeId: ctx.storeId,
          codeHash: 'x',
          expiresAt: new Date(Date.now() + 60_000),
          createdAt: new Date(Date.now() - (i + 2) * 60_000),
        },
      });
    }
    const before = sender.sent.length;
    expect(await auth.start(ctx.subdomain, p.local)).toMatchObject({
      sent: true,
    });
    expect(sender.sent.length).toBe(before);

    // Por tienda: 60 cada 10 minutos.
    await prisma.flikkerAccountVerification.createMany({
      data: Array.from({ length: 60 }, (_, i) => ({
        phoneE164: `+5989${String(i).padStart(7, '0')}`,
        storeId: ctx.storeId,
        codeHash: 'x',
        expiresAt: new Date(Date.now() + 60_000),
      })),
    });
    phones.push(
      ...Array.from(
        { length: 60 },
        (_, i) => `+5989${String(i).padStart(7, '0')}`,
      ),
    );
    await expect(
      auth.start(ctx.subdomain, phone().local),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('límite por IP en la API pública: el 6.º pedido de código en 10 minutos es 429', async () => {
    const ctx = await store();
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await http()
        .post(`/public/stores/${ctx.subdomain}/buyer/otp/start`)
        .send({ phone: phone().local });
      codes.push(res.status);
    }
    expect(codes.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(codes[5]).toBe(429);
  });

  it('login, logout y revocación; una sesión vencida o de otra tienda no vale', async () => {
    const a = await store();
    const b = await store();
    const r = await login(a);
    expect((await auth.session(b.subdomain, r.token)).authenticated).toBe(
      false,
    );
    await http()
      .post(`/public/stores/${a.subdomain}/buyer/logout`)
      .set('x-commerce-buyer-session', r.token)
      .expect(200);
    expect((await auth.session(a.subdomain, r.token)).authenticated).toBe(
      false,
    );
    const revoked = await prisma.commerceBuyerSession.findUniqueOrThrow({
      where: { tokenHash: hashBuyerToken(r.token) },
    });
    expect(revoked).toMatchObject({ revokeReason: 'LOGOUT' });
    expect(revoked.revokedAt).not.toBeNull();

    const expired = await login(a);
    await prisma.commerceBuyerSession.update({
      where: { tokenHash: hashBuyerToken(expired.token) },
      data: {
        expiresAt: new Date(Date.now() - 1000),
        createdAt: new Date(Date.now() - 2000),
      },
    });
    expect((await auth.session(a.subdomain, expired.token)).authenticated).toBe(
      false,
    );
    // Tokens mal formados o inventados: no autentican.
    for (const t of [undefined, '', 'x', 'A'.repeat(43), r.token + 'x']) {
      expect((await auth.session(a.subdomain, t)).authenticated).toBe(false);
    }
    // La API también responde por HTTP sin filtrar nada.
    const res = await http()
      .get(`/public/stores/${a.subdomain}/buyer/session`)
      .set('x-commerce-buyer-session', expired.token)
      .expect(200);
    expect(res.body).toEqual({
      authenticated: false,
      methods: { otp: true, miFlikker: true },
    });
  });

  // ── Pedido vinculado ─────────────────────────────────────────────────────

  it('cliente nuevo: el pedido queda vinculado a un Customer creado con el celular VERIFICADO', async () => {
    const ctx = await store();
    const r = await login(ctx);
    const { order } = await place(ctx, body(r.phone.local, 'Lucía'), r.token);
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    const customer = await prisma.customer.findUniqueOrThrow({
      where: { id: row.customerId! },
    });
    expect(customer).toMatchObject({
      businessId: ctx.biz,
      phoneE164: r.phone.e164,
      origin: 'commerce',
      name: 'Lucía',
    });
    expect(row.flikkerAccountId).toBe(customer.flikkerAccountId);
    expect(row.buyerLinkedAt).not.toBeNull();
  });

  it('cliente existente ya vinculado: se reutiliza; cliente existente con el mismo celular sin cuenta: se vincula (celular verificado)', async () => {
    const ctx = await store();
    const p = phone();
    const legacy = await prisma.customer.create({
      data: {
        businessId: ctx.biz,
        name: 'Cliente del local',
        phoneE164: p.e164,
        origin: 'checkin',
      },
    });
    const r = await login(ctx, p);
    const first = await place(ctx, body(p.local), r.token);
    const second = await place(ctx, body(p.local), r.token);
    const rows = await prisma.commerceOrder.findMany({
      where: { id: { in: [first.order.id, second.order.id] } },
    });
    expect(rows.map((o) => o.customerId)).toEqual([legacy.id, legacy.id]);
    expect(
      (await prisma.customer.findUniqueOrThrow({ where: { id: legacy.id } }))
        .flikkerAccountId,
    ).toBe(rows[0].flikkerAccountId);
    expect(
      await prisma.customer.count({ where: { businessId: ctx.biz } }),
    ).toBe(1);
  });

  it('teléfono de contacto distinto: el pedido lleva ese contacto, pero la identidad sigue siendo la de la cuenta', async () => {
    const ctx = await store();
    const r = await login(ctx);
    const other = phone();
    const someone = await prisma.customer.create({
      data: {
        businessId: ctx.biz,
        name: 'Otra persona',
        phoneE164: other.e164,
        origin: 'checkin',
      },
    });
    const { order } = await place(
      ctx,
      body(other.local, 'Regalo para Juan'),
      r.token,
    );
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row.buyerPhoneE164).toBe(other.e164);
    expect(row.customerId).not.toBe(someone.id);
    const customer = await prisma.customer.findUniqueOrThrow({
      where: { id: row.customerId! },
    });
    expect(customer.phoneE164).toBe(r.phone.e164);
    expect(
      (await prisma.customer.findUniqueOrThrow({ where: { id: someone.id } }))
        .flikkerAccountId,
    ).toBeNull();
  });

  it('invitado: sin sesión no hay vínculo, aunque el celular del formulario sea de un cliente', async () => {
    const ctx = await store();
    const p = phone();
    await prisma.customer.create({
      data: {
        businessId: ctx.biz,
        name: 'Cliente',
        phoneE164: p.e164,
        origin: 'checkin',
      },
    });
    const { order } = await place(ctx, body(p.local));
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row).toMatchObject({
      customerId: null,
      flikkerAccountId: null,
      buyerLinkedAt: null,
    });
    expect(
      await prisma.customer.count({ where: { businessId: ctx.biz } }),
    ).toBe(1);
  });

  it('sesión inválida al confirmar (otra tienda, revocada): rechaza el pedido; nunca lo coloca como invitado en silencio', async () => {
    const a = await store();
    const b = await store();
    const r = await login(b);
    await expect(place(a, body(r.phone.local), r.token)).rejects.toMatchObject({
      response: { code: 'BUYER_SESSION_INVALID' },
    });
    expect(
      await prisma.commerceOrder.count({ where: { storeId: a.storeId } }),
    ).toBe(0);
  });

  it('pedido de prueba (vista previa) con sesión: nunca se vincula', async () => {
    const ctx = await store();
    const r = await login(ctx);
    const { order } = await place(ctx, body(r.phone.local), r.token, 'preview');
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row).toMatchObject({
      test: true,
      customerId: null,
      flikkerAccountId: null,
    });
  });

  it('diez colocaciones simultáneas de un cliente nuevo: un solo Customer', async () => {
    const ctx = await store();
    const r = await login(ctx);
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { maxConcurrentOrders: null },
    });
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        place(ctx, body(r.phone.local), r.token),
      ),
    );
    const ok = results.filter((x) => x.status === 'fulfilled');
    expect(ok.length).toBeGreaterThanOrEqual(3); // el límite de pendientes por celular corta el resto (429)
    expect(
      await prisma.customer.count({ where: { businessId: ctx.biz } }),
    ).toBe(1);
    const linked = await prisma.commerceOrder.findMany({
      where: { storeId: ctx.storeId },
      select: { customerId: true },
    });
    expect(new Set(linked.map((o) => o.customerId)).size).toBe(1);
  });

  it('aislamiento entre negocios: la misma cuenta compra en dos tiendas y queda como Customer distinto en cada negocio', async () => {
    const a = await store();
    const b = await store();
    const p = phone();
    const ra = await login(a, p);
    const { order: oa } = await place(a, body(p.local), ra.token);
    // Espera entre envíos por teléfono (60 s): se corre el reloj del código anterior.
    await prisma.flikkerAccountVerification.updateMany({
      where: { phoneE164: p.e164 },
      data: { createdAt: new Date(Date.now() - 120_000) },
    });
    const rb = await login(b, p);
    const { order: ob } = await place(b, body(p.local), rb.token);
    const [rowA, rowB] = await Promise.all([
      prisma.commerceOrder.findUniqueOrThrow({ where: { id: oa.id } }),
      prisma.commerceOrder.findUniqueOrThrow({ where: { id: ob.id } }),
    ]);
    expect(rowA.flikkerAccountId).toBe(rowB.flikkerAccountId);
    expect(rowA.customerId).not.toBe(rowB.customerId);
    const [ca, cb] = await Promise.all([
      prisma.customer.findUniqueOrThrow({ where: { id: rowA.customerId! } }),
      prisma.customer.findUniqueOrThrow({ where: { id: rowB.customerId! } }),
    ]);
    expect([ca.businessId, cb.businessId]).toEqual([a.biz, b.biz]);
    // La sesión de B no ve datos de A.
    const viewB = await auth.session(b.subdomain, rb.token);
    expect(viewB).toMatchObject({
      authenticated: true,
      buyer: { name: cb.name },
    });
  });

  // ── Fidelización automática ──────────────────────────────────────────────

  it('flujo completo: verificado → pedido → aceptar → preparar → listo → retirado → cobro → completar → sello; visita el mismo día = 1 sello; devolución confirmada con la visita en pie = conserva', async () => {
    const ctx = await store();
    const r = await login(ctx);
    const { order } = await place(ctx, body(r.phone.local), r.token);
    const customerId = (
      await prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })
    ).customerId!;
    // Tarjeta en curso del cliente (como la tendría por visitas anteriores).
    await prisma.customerRewardGoal.create({
      data: {
        businessId: ctx.biz,
        customerId,
        incentiveDefinitionId: ctx.incentiveId,
        startingVisitCount: 0,
        targetAdditionalVisits: 5,
        reasonCode: 'TEST',
        segmentAtCreation: CustomerSegment.NEW,
        activatedAt: new Date(Date.now() - 10 * 24 * 3600_000),
      },
    });
    for (const action of [
      'ACCEPT',
      'START_PREPARING',
      'MARK_READY',
      'MARK_PICKED_UP',
    ])
      await step(ctx, order.id, action);
    await http()
      .post(`/commerce/orders/${order.id}/payment/cash`)
      .set(ctx.h)
      .expect(200);
    await step(ctx, order.id, 'COMPLETE');
    await drain();
    const credit = await prisma.commerceLoyaltyCredit.findUniqueOrThrow({
      where: { orderId: order.id },
    });
    expect(credit).toMatchObject({ status: Status.CREDITED, customerId });
    expect(credit.unlockEvaluatedAt).not.toBeNull();
    expect(
      (await orchestrator.currentView(ctx.biz, customerId)).goal,
    ).toMatchObject({ progressVisits: 1, commerceStamps: 1 });

    // Visita presencial el mismo día local: sigue siendo 1 sello.
    const completedAt = (
      await prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })
    ).completedAt!;
    await prisma.visit.create({
      data: {
        businessId: ctx.biz,
        customerId,
        occurredAt: completedAt,
        visitDayKey: localDayKey(completedAt, TZ),
        verificationType: 'persistent_session',
      },
    });
    expect(
      (await orchestrator.currentView(ctx.biz, customerId)).goal,
    ).toMatchObject({ progressVisits: 1, visitProgress: 1, commerceStamps: 0 });

    // Devolución confirmada: el sello del día lo sigue dando la visita.
    await prisma.commerceOrder.update({
      where: { id: order.id },
      data: { paymentStatus: 'REFUNDED' },
    });
    await prisma.$transaction(async (tx) => {
      const o = await tx.commerceOrder.findUniqueOrThrow({
        where: { id: order.id },
      });
      await recordOrderEvent(tx, o, {
        type: 'refund_completed',
        actorType: 'STAFF',
      });
    });
    await drain();
    expect(
      (
        await prisma.commerceLoyaltyCredit.findUniqueOrThrow({
          where: { orderId: order.id },
        })
      ).status,
    ).toBe(Status.REVERSED);
    expect(
      (await orchestrator.currentView(ctx.biz, customerId)).goal,
    ).toMatchObject({ progressVisits: 1, visitProgress: 1 });
  });

  // ── Sin mensajes reales ─────────────────────────────────────────────────

  it('sin mensajes reales: el código solo va al buzón simulado; en producción el login no existe', async () => {
    expect(sender).toBeInstanceOf(SimulatedBuyerOtpSender);
    expect(sender.mode).toBe('simulated');
    expect(
      buyerOtpModeFromEnv({
        NODE_ENV: 'production',
        COMMERCE_BUYER_OTP_MODE: 'simulated',
      }),
    ).toBe('off');
    expect(buyerOtpModeFromEnv({ NODE_ENV: 'development' })).toBe('off');
    const ctx = await store();
    const before = sender.sent.length;
    const p = phone();
    await auth.start(ctx.subdomain, p.local);
    expect(sender.sent.length).toBe(before + 1);
    expect(sender.sent.at(-1)).toMatchObject({ phoneE164: p.e164 });
  });

  it('con el login apagado, la API responde 404 y comprar como invitado sigue funcionando', async () => {
    const ctx = await store();
    process.env.COMMERCE_LOCAL_PUBLIC_CART = '0';
    try {
      await expect(
        auth.start(ctx.subdomain, phone().local),
      ).rejects.toMatchObject({ status: 404 });
    } finally {
      process.env.COMMERCE_LOCAL_PUBLIC_CART = '1';
    }
    const { order } = await place(ctx, body(phone().local));
    expect(order.id).toBeTruthy();
  });
});
