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
import { OrderOutboxProcessor } from '../notifications/order-outbox.processor';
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
import {
  AUTH_CODES_PER_10_MIN,
  BuyerConnectService,
  pkceChallenge,
  storeReturnUrl,
} from './buyer-connect.service';
import { FlikkerAccountSessionsRepository } from '../../flikker-account/flikker-account-sessions.repository';
import { hashBuyerToken } from './buyer-identity';
import { BUYER_OTP_SENDER, SimulatedBuyerOtpSender } from './buyer-otp.sender';
import { CommerceBuyerModule } from './commerce-buyer.module';

/**
 * C5.3 — "Continuar con Mi Flikker": autorización en el host central
 * (sesión global), código de un solo uso + PKCE, canje en el servidor de la
 * tienda, sesión de comprador de ESA tienda, tiendas conectadas y revocación.
 * Contra Postgres real. Ningún mensaje real.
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

describe('Flikker Commerce — C5.3 Continuar con Mi Flikker (integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let auth: BuyerAuthService;
  let connect: BuyerConnectService;
  let central: FlikkerAccountSessionsRepository;
  let sender: SimulatedBuyerOtpSender;
  let placement: OrderPlacementService;
  let checkout: StorefrontCheckoutService;
  let outbox: OrderOutboxProcessor;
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
    delete process.env.COMMERCE_STORE_DEV_ORIGIN_PORT;
    dir = mkdtempSync(join(tmpdir(), 'c53-'));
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
    connect = moduleRef.get(BuyerConnectService);
    central = moduleRef.get(FlikkerAccountSessionsRepository);
    sender = moduleRef.get(BUYER_OTP_SENDER);
    placement = moduleRef.get(OrderPlacementService);
    checkout = moduleRef.get(StorefrontCheckoutService);
    outbox = moduleRef.get(OrderOutboxProcessor);
    orchestrator = moduleRef.get(RewardGoalOrchestratorService);
    const processOnce = outbox.processOnce.bind(outbox);
    outbox.processOnce = (w, l, n) =>
      processOnce(w, l, n ?? new Date(), businesses);
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
    await prisma.commerceOrder.deleteMany({ where });
    await prisma.commerceBuyerSession.deleteMany({ where });
    await prisma.commerceBuyerAuthCode.deleteMany({ where });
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
    await prisma.flikkerAccountSession.deleteMany({
      where: { flikkerAccount: { phoneE164: { in: phones } } },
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
    const b = await createTestBusiness(prisma, `c53-${s}-${label}`);
    await prisma.business.update({
      where: { id: b.id },
      data: { experienceVersion: ExperienceVersion.CHECKIN_V2, timezone: TZ },
    });
    businesses.push(b.id);
    const u = await createTestUser(prisma, `c53-${s}-${label}-o`);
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

  // ── Fixtures de C5.3 ────────────────────────────────────────────────────

  /** Persona con su sesión de Mi Flikker abierta en el host central. */
  async function centralUser(p = phone()) {
    const account = await prisma.flikkerAccount.create({
      data: { phoneE164: p.e164 },
    });
    const { rawToken } = await central.issue(account.id, 'jest');
    return { accountId: account.id, central: rawToken, phone: p };
  }
  const verifier = () => randomBytes(32).toString('base64url');

  async function connectTo(ctx: Ctx, user: { central: string }) {
    const v = verifier();
    const { code, redirectUri } = await connect.authorize(
      ctx.subdomain,
      user.central,
      pkceChallenge(v),
      'S256',
    );
    return { code, verifier: v, redirectUri };
  }
  const invalidGrant = { response: { code: 'INVALID_GRANT' } };

  // ── Autorización en el host central ────────────────────────────────────

  it('con sesión central: muestra la tienda y la identidad enmascarada; sin sesión: 401; tienda no publicada, reservada o inexistente: 404', async () => {
    const ctx = await store();
    const user = await centralUser();
    const view = await connect.view(ctx.subdomain, user.central);
    expect(view).toEqual({
      store: {
        name: expect.stringMatching(/^Tienda /),
        subdomain: ctx.subdomain,
      },
      account: {
        phoneMasked: expect.stringMatching(/^\+598 9•• ••• \d{3}$/),
        firstName: null,
      },
      alreadyConnected: false,
      redirectUri: `https://${ctx.subdomain}.flikker.uy/cuenta/vuelta`,
    });
    expect(JSON.stringify(view)).not.toContain(user.phone.e164);
    await expect(connect.view(ctx.subdomain, undefined)).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      connect.view(ctx.subdomain, 'x'.repeat(43)),
    ).rejects.toMatchObject({ status: 401 });
    for (const sub of ['admin', 'cuenta', 'no-existe-zz9', 'A..b']) {
      await expect(connect.view(sub, user.central)).rejects.toMatchObject({
        status: 404,
      });
    }
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { status: 'CONFIGURED_UNPUBLISHED' },
    });
    await expect(
      connect.authorize(
        ctx.subdomain,
        user.central,
        pkceChallenge(verifier()),
        'S256',
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('autorizar: código de 32 bytes, solo el hash, 60 s, atado a cuenta + tienda + challenge; vuelta derivada en el servidor', async () => {
    const ctx = await store();
    const user = await centralUser();
    const v = verifier();
    const { code, redirectUri } = await connect.authorize(
      ctx.subdomain,
      user.central,
      pkceChallenge(v),
      'S256',
    );
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(redirectUri).toBe(
      `https://${ctx.subdomain}.flikker.uy/cuenta/vuelta`,
    );
    const row = await prisma.commerceBuyerAuthCode.findFirstOrThrow({
      where: { flikkerAccountId: user.accountId },
    });
    expect(row).toMatchObject({
      storeId: ctx.storeId,
      businessId: ctx.biz,
      codeChallenge: pkceChallenge(v),
      consumedAt: null,
    });
    expect(JSON.stringify(row)).not.toContain(code);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(60_000);
    // La base rechaza un código de más de 60 s aunque alguien lo intente.
    await expect(
      prisma.$executeRaw`UPDATE commerce_buyer_auth_codes SET expires_at = created_at + interval '61 seconds' WHERE id = ${row.id}`,
    ).rejects.toThrow(/commerce_buyer_auth_codes_shape_check/);
    // Autorizar no habilita consentimiento promocional.
    expect(
      await prisma.customerConsentEvent.count({
        where: { customer: { flikkerAccountId: user.accountId } },
      }),
    ).toBe(0);
  });

  it('challenge inválido o método plain: rechazado sin emitir código', async () => {
    const ctx = await store();
    const user = await centralUser();
    for (const [challenge, method] of [
      [pkceChallenge(verifier()), 'plain'],
      ['corto', 'S256'],
      ['x'.repeat(42) + '=', 'S256'],
    ]) {
      await expect(
        connect.authorize(ctx.subdomain, user.central, challenge, method),
      ).rejects.toMatchObject(invalidGrant);
    }
    expect(
      await prisma.commerceBuyerAuthCode.count({
        where: { flikkerAccountId: user.accountId },
      }),
    ).toBe(0);
  });

  it('la vuelta nunca viene del navegador: dominio configurado; puerto local solo fuera de producción; reservados, nunca', () => {
    expect(storeReturnUrl('cafe', { NODE_ENV: 'test' })).toBe(
      'https://cafe.flikker.uy/cuenta/vuelta',
    );
    expect(
      storeReturnUrl('cafe', {
        NODE_ENV: 'development',
        COMMERCE_STORE_DEV_ORIGIN_PORT: '3100',
      }),
    ).toBe('http://cafe.localhost:3100/cuenta/vuelta');
    expect(
      storeReturnUrl('cafe', {
        NODE_ENV: 'production',
        COMMERCE_STORE_DEV_ORIGIN_PORT: '3100',
      }),
    ).toBe('https://cafe.flikker.uy/cuenta/vuelta');
    expect(
      storeReturnUrl('cafe', {
        NODE_ENV: 'development',
        COMMERCE_STORE_DEV_ORIGIN_PORT: '3100@evil.com',
      }),
    ).toBe('https://cafe.flikker.uy/cuenta/vuelta');
    for (const bad of ['admin', 'evil.com', 'a', 'x/../y', 'cafe.evil'])
      expect(() => storeReturnUrl(bad, { NODE_ENV: 'test' })).toThrow();
  });

  // ── Canje en la tienda ─────────────────────────────────────────────────

  it('canje correcto: sesión de ESTA tienda para la cuenta; nunca otra sesión global; el código no se reutiliza', async () => {
    const ctx = await store();
    const user = await centralUser();
    const { code, verifier: v } = await connectTo(ctx, user);
    const r = await connect.exchange(ctx.subdomain, code, v, 'jest');
    expect(r.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.buyer.phoneE164).toBe(user.phone.e164);
    const row = await prisma.commerceBuyerSession.findUniqueOrThrow({
      where: { tokenHash: hashBuyerToken(r.token) },
    });
    expect(row).toMatchObject({
      storeId: ctx.storeId,
      businessId: ctx.biz,
      flikkerAccountId: user.accountId,
    });
    // Solo la sesión central que ya tenía: el canje no crea otra.
    expect(
      await prisma.flikkerAccountSession.count({
        where: { flikkerAccountId: user.accountId },
      }),
    ).toBe(1);
    expect(await auth.session(ctx.subdomain, r.token)).toMatchObject({
      authenticated: true,
      methods: { miFlikker: true },
    });
    await expect(
      connect.exchange(ctx.subdomain, code, v, null),
    ).rejects.toMatchObject(invalidGrant);
  });

  it('PKCE incorrecto: rechazado y el código queda quemado (ni el verificador correcto sirve después)', async () => {
    const ctx = await store();
    const user = await centralUser();
    const { code, verifier: v } = await connectTo(ctx, user);
    await expect(
      connect.exchange(ctx.subdomain, code, verifier(), null),
    ).rejects.toMatchObject(invalidGrant);
    await expect(
      connect.exchange(ctx.subdomain, code, v, null),
    ).rejects.toMatchObject(invalidGrant);
    expect(
      await prisma.commerceBuyerSession.count({
        where: { flikkerAccountId: user.accountId },
      }),
    ).toBe(0);
  });

  it('código vencido (61 s), inexistente o con formato inválido: el mismo rechazo', async () => {
    const ctx = await store();
    const user = await centralUser();
    const { code, verifier: v } = await connectTo(ctx, user);
    await expect(
      connect.exchange(
        ctx.subdomain,
        code,
        v,
        null,
        new Date(Date.now() + 61_000),
      ),
    ).rejects.toMatchObject(invalidGrant);
    await expect(
      connect.exchange(
        ctx.subdomain,
        randomBytes(32).toString('base64url'),
        v,
        null,
      ),
    ).rejects.toMatchObject(invalidGrant);
    for (const bad of ['', 'abc', null, 42, `${code}x`]) {
      await expect(
        connect.exchange(ctx.subdomain, bad, v, null),
      ).rejects.toMatchObject(invalidGrant);
    }
    await expect(
      connect.exchange(ctx.subdomain, code, 'corto', null),
    ).rejects.toMatchObject(invalidGrant);
  });

  it('diez canjes simultáneos del mismo código: una sola sesión', async () => {
    const ctx = await store();
    const user = await centralUser();
    const { code, verifier: v } = await connectTo(ctx, user);
    const settled = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        connect.exchange(ctx.subdomain, code, v, null),
      ),
    );
    expect(settled.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(
      await prisma.commerceBuyerSession.count({
        where: { flikkerAccountId: user.accountId },
      }),
    ).toBe(1);
  });

  it('tienda de origen ≠ destino: un código de A no sirve en B (y queda quemado); la sesión de A no identifica en B', async () => {
    const a = await store();
    const b = await store();
    const user = await centralUser();
    const { code, verifier: v } = await connectTo(a, user);
    await expect(
      connect.exchange(b.subdomain, code, v, null),
    ).rejects.toMatchObject(invalidGrant);
    await expect(
      connect.exchange(a.subdomain, code, v, null),
    ).rejects.toMatchObject(invalidGrant);
    const again = await connectTo(a, user);
    const r = await connect.exchange(
      a.subdomain,
      again.code,
      again.verifier,
      null,
    );
    expect(await auth.session(b.subdomain, r.token)).toMatchObject({
      authenticated: false,
    });
    await expect(
      place(b, body(user.phone.local), r.token),
    ).rejects.toMatchObject({ response: { code: 'BUYER_SESSION_INVALID' } });
  });

  it('límite por cuenta: el código 21 en 10 minutos es 429', async () => {
    const ctx = await store();
    const user = await centralUser();
    for (let i = 0; i < AUTH_CODES_PER_10_MIN; i++) await connectTo(ctx, user);
    await expect(connectTo(ctx, user)).rejects.toMatchObject({ status: 429 });
  });

  // ── HTTP ───────────────────────────────────────────────────────────────

  it('HTTP: autorizar exige la sesión central; ni autorizar ni canjear aceptan una URL de vuelta o campos extra', async () => {
    const ctx = await store();
    const user = await centralUser();
    const challenge = pkceChallenge(verifier());
    const url = `/public/flikker-account/connect/${ctx.subdomain}`;
    await http()
      .post(url)
      .send({ codeChallenge: challenge, codeChallengeMethod: 'S256' })
      .expect(401);
    await http()
      .post(url)
      .set('x-flikker-account-session', user.central)
      .send({
        codeChallenge: challenge,
        codeChallengeMethod: 'S256',
        redirectUri: 'https://evil.example',
      })
      .expect(400);
    const ok = await http()
      .post(url)
      .set('x-flikker-account-session', user.central)
      .send({ codeChallenge: challenge, codeChallengeMethod: 'S256' })
      .expect(200);
    const granted = ok.body as Body;
    expect(ok.headers['cache-control']).toBe('private, no-store');
    expect(granted.redirectUri).toBe(
      `https://${ctx.subdomain}.flikker.uy/cuenta/vuelta`,
    );
    const exchange = `/public/stores/${ctx.subdomain}/buyer/connect/exchange`;
    await http()
      .post(exchange)
      .send({ code: granted.code, codeVerifier: verifier(), redirectUri: 'x' })
      .expect(400);
    const bad = await http()
      .post(exchange)
      .send({ code: granted.code, codeVerifier: verifier() })
      .expect(400);
    expect(bad.body).toMatchObject({ code: 'INVALID_GRANT' });
    expect(JSON.stringify(bad.body)).not.toContain(granted.code);
  });

  // ── Tiendas conectadas ─────────────────────────────────────────────────

  it('tiendas conectadas: lista por cuenta; revocar una (efectivo en el servidor); otra cuenta no puede; "cerrar todas"; cerrar la sesión central no cierra tiendas', async () => {
    const a = await store();
    const b = await store();
    const user = await centralUser();
    const other = await centralUser();
    const ca = await connectTo(a, user);
    const sa = await connect.exchange(a.subdomain, ca.code, ca.verifier, null);
    const cb = await connectTo(b, user);
    const sb = await connect.exchange(b.subdomain, cb.code, cb.verifier, null);
    const list = await connect.listStores(user.central);
    expect(list.map((x) => x.subdomain).sort()).toEqual(
      [a.subdomain, b.subdomain].sort(),
    );
    expect(list.every((x) => x.status === 'ACTIVE')).toBe(true);
    expect(JSON.stringify(list)).not.toMatch(/token|hash/i);
    expect(await connect.listStores(other.central)).toEqual([]);

    const idA = list.find((x) => x.subdomain === a.subdomain)!.id;
    await expect(connect.revoke(other.central, idA)).rejects.toMatchObject({
      status: 404,
    });
    expect(await auth.session(a.subdomain, sa.token)).toMatchObject({
      authenticated: true,
    });

    // Cerrar la sesión central NO cierra las tiendas.
    const second = await central.issue(user.accountId, 'jest');
    await central.revoke(user.central);
    expect(await auth.session(a.subdomain, sa.token)).toMatchObject({
      authenticated: true,
    });

    await connect.revoke(second.rawToken, idA);
    expect(await auth.session(a.subdomain, sa.token)).toMatchObject({
      authenticated: false,
    });
    await expect(
      place(a, body(user.phone.local), sa.token),
    ).rejects.toMatchObject({ response: { code: 'BUYER_SESSION_INVALID' } });
    expect(await auth.session(b.subdomain, sb.token)).toMatchObject({
      authenticated: true,
    });
    expect(
      (await connect.listStores(second.rawToken)).find((x) => x.id === idA)
        ?.status,
    ).toBe('REVOKED');

    expect(await connect.revokeAll(second.rawToken)).toEqual({ revoked: 1 });
    expect(await auth.session(b.subdomain, sb.token)).toMatchObject({
      authenticated: false,
    });
    // Sin sesión central viva, nada de esto existe.
    await expect(connect.listStores(user.central)).rejects.toMatchObject({
      status: 401,
    });
  });

  it('compatibilidad con el OTP: la sesión por código aparece en tiendas conectadas y conviven', async () => {
    const ctx = await store();
    const user = await centralUser();
    const otp = await login(ctx, user.phone);
    const c = await connectTo(ctx, user);
    const viaMf = await connect.exchange(
      ctx.subdomain,
      c.code,
      c.verifier,
      null,
    );
    expect(await connect.listStores(user.central)).toHaveLength(2);
    expect(await auth.session(ctx.subdomain, otp.token)).toMatchObject({
      authenticated: true,
    });
    expect(await auth.session(ctx.subdomain, viaMf.token)).toMatchObject({
      authenticated: true,
    });
    expect(
      (await connect.view(ctx.subdomain, user.central)).alreadyConnected,
    ).toBe(true);
  });

  // ── Integración con Commerce ───────────────────────────────────────────

  it('compra con la sesión conectada: vínculo al Customer ya vinculado (sin duplicar) → cobrar y completar → sello por C5.1', async () => {
    const ctx = await store();
    const user = await centralUser();
    const existing = await prisma.customer.create({
      data: {
        businessId: ctx.biz,
        name: 'Ana Existente',
        phoneE164: user.phone.e164,
        flikkerAccountId: user.accountId,
      },
    });
    const c = await connectTo(ctx, user);
    const s = await connect.exchange(ctx.subdomain, c.code, c.verifier, null);
    expect(s.buyer.name).toBe('Ana Existente');
    const { order } = await place(
      ctx,
      body('099 000 222', 'Retira otra persona'),
      s.token,
    );
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row).toMatchObject({
      customerId: existing.id,
      flikkerAccountId: user.accountId,
    });
    expect(
      await prisma.customer.count({
        where: { businessId: ctx.biz, phoneE164: user.phone.e164 },
      }),
    ).toBe(1);
    await prisma.customerRewardGoal.create({
      data: {
        businessId: ctx.biz,
        customerId: existing.id,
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
    expect(
      await prisma.commerceLoyaltyCredit.findUniqueOrThrow({
        where: { orderId: order.id },
      }),
    ).toMatchObject({ status: Status.CREDITED, customerId: existing.id });
    expect(
      (await orchestrator.currentView(ctx.biz, existing.id)).goal,
    ).toMatchObject({ commerceStamps: 1 });
  });

  it('compra como invitado sigue disponible con el ingreso por Mi Flikker habilitado', async () => {
    const ctx = await store();
    const { order } = await place(ctx, body('099 555 111', 'Invitado'));
    const row = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row.customerId).toBeNull();
    expect(row.flikkerAccountId).toBeNull();
  });

  it('con el carrito público apagado, conectar no existe (404) y no se emiten códigos', async () => {
    const ctx = await store();
    const user = await centralUser();
    process.env.COMMERCE_LOCAL_PUBLIC_CART = '0';
    try {
      await expect(
        connect.view(ctx.subdomain, user.central),
      ).rejects.toMatchObject({ status: 404 });
      await expect(connectTo(ctx, user)).rejects.toMatchObject({
        status: 404,
      });
    } finally {
      process.env.COMMERCE_LOCAL_PUBLIC_CART = '1';
    }
    expect(
      await prisma.commerceBuyerAuthCode.count({
        where: { flikkerAccountId: user.accountId },
      }),
    ).toBe(0);
  });
});
