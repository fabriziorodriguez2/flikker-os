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
import { FlikkerAccountVerificationsRepository } from '../../flikker-account/flikker-account-verifications.repository';
import {
  createTestBusiness,
  createTestMembership,
  createTestUser,
  makeTestSuffix,
} from '../../reviews/reviews.test-helpers';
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
import { recordOrderEvent } from '../orders/order-events';
import { OrderClaimService } from '../orders/order-claim.service';
import { trackingToken } from '../orders/tracking-token';
import { CommerceLoyaltyService } from '../loyalty/commerce-loyalty.service';
import { randomUUID } from 'crypto';
import { BUYER_OTP_SENDER, SimulatedBuyerOtpSender } from './buyer-otp.sender';
import { CommerceBuyerModule } from './commerce-buyer.module';

/**
 * C5.4 — Reclamar una compra hecha como invitado: enlace privado, código al
 * celular DECLARADO del comprador, vínculo atómico con comprobante y sello por
 * C5.1. Contra Postgres real. Ningún mensaje real (envío simulado en memoria).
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

describe('Flikker Commerce — C5.4 reclamo de compras de invitado (integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let auth: BuyerAuthService;
  let claims: OrderClaimService;
  let loyalty: CommerceLoyaltyService;
  let sender: SimulatedBuyerOtpSender;
  let placement: OrderPlacementService;
  let checkout: StorefrontCheckoutService;
  let outbox: OrderOutboxProcessor;
  let verifications: FlikkerAccountVerificationsRepository;
  let dir: string;
  const s = makeTestSuffix();
  const businesses: string[] = [];
  const users: string[] = [];
  const phones: string[] = [];
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    process.env.COMMERCE_LOCAL_PUBLIC_CART = '1';
    process.env.COMMERCE_BUYER_OTP_MODE = 'simulated';
    dir = mkdtempSync(join(tmpdir(), 'c54-'));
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
    claims = moduleRef.get(OrderClaimService);
    loyalty = moduleRef.get(CommerceLoyaltyService);
    sender = moduleRef.get(BUYER_OTP_SENDER);
    placement = moduleRef.get(OrderPlacementService);
    checkout = moduleRef.get(StorefrontCheckoutService);
    outbox = moduleRef.get(OrderOutboxProcessor);
    verifications = moduleRef.get(FlikkerAccountVerificationsRepository);
    const processOnce = outbox.processOnce.bind(outbox);
    outbox.processOnce = (w, l, n) =>
      processOnce(w, l, n ?? new Date(), businesses);
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
    await prisma.commerceOrder.deleteMany({ where });
    await prisma.commerceBuyerSession.deleteMany({ where });
    await prisma.commerceOrderClaim.deleteMany({ where });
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
    const b = await createTestBusiness(prisma, `c54-${s}-${label}`);
    await prisma.business.update({
      where: { id: b.id },
      data: { experienceVersion: ExperienceVersion.CHECKIN_V2, timezone: TZ },
    });
    businesses.push(b.id);
    const u = await createTestUser(prisma, `c54-${s}-${label}-o`);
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

  // ── Fixtures de C5.4 ────────────────────────────────────────────────────

  const tokenOf = (orderId: string) => trackingToken(orderId, 1);
  const forOther = (
    contactPhone: string,
    purchaserPhone?: string,
    name = 'Bruno (recibe)',
  ): Body => {
    const b = body(contactPhone, name);
    b.buyer = {
      ...b.buyer,
      orderedFor: 'OTHER',
      ...(purchaserPhone ? { purchaserPhone } : {}),
    };
    return b;
  };
  /** Pedido de invitado "para mí" con el celular `p`. */
  async function guestOrder(ctx: Ctx, p = phone()) {
    const { order } = await place(ctx, body(p.local));
    return { orderId: order.id, token: tokenOf(order.id), p };
  }
  async function completeAndPay(ctx: Ctx, orderId: string) {
    for (const action of [
      'ACCEPT',
      'START_PREPARING',
      'MARK_READY',
      'MARK_PICKED_UP',
    ])
      await step(ctx, orderId, action);
    await http()
      .post(`/commerce/orders/${orderId}/payment/cash`)
      .set(ctx.h)
      .expect(200);
    await step(ctx, orderId, 'COMPLETE');
  }
  /** Inicia el reclamo y devuelve el código que llegó al buzón simulado. */
  async function startClaim(ctx: Ctx, token: string, to: string, now?: Date) {
    const before = sender.sent.length;
    const r = await claims.start(ctx.subdomain, token, now);
    expect(r.sent).toBe(true);
    const sent = sender.sent.slice(before);
    // El código va SOLO al celular declarado del comprador.
    expect(sent.every((m) => m.phoneE164 === to)).toBe(true);
    return sender.lastCodeFor(to)!;
  }
  const outboxOf = (orderId: string, type: string) =>
    prisma.commerceOrderOutbox.count({ where: { orderId, type } });

  // ── Modelo ─────────────────────────────────────────────────────────────

  it('al comprar queda fijo quién compra: "para mí" = contacto; "para otra persona" = su celular propio o nada; nadie lo puede cambiar después', async () => {
    const ctx = await store();
    const self = await guestOrder(ctx);
    const me = phone();
    const them = phone();
    const { order: gift } = await place(ctx, forOther(them.local, me.local));
    const { order: anon } = await place(ctx, forOther(them.local));
    const rows = await prisma.commerceOrder.findMany({
      where: { id: { in: [self.orderId, gift.id, anon.id] } },
      select: {
        id: true,
        orderedFor: true,
        purchaserPhoneE164: true,
        buyerPhoneE164: true,
      },
    });
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by[self.orderId]).toMatchObject({
      orderedFor: 'SELF',
      purchaserPhoneE164: self.p.e164,
    });
    expect(by[gift.id]).toMatchObject({
      orderedFor: 'OTHER',
      purchaserPhoneE164: me.e164,
      buyerPhoneE164: them.e164,
    });
    expect(by[anon.id]).toMatchObject({
      orderedFor: 'OTHER',
      purchaserPhoneE164: null,
    });
    await expect(
      prisma.commerceOrder.update({
        where: { id: gift.id },
        data: { purchaserPhoneE164: them.e164 },
      }),
    ).rejects.toThrow(/comprador declarado no se puede cambiar/);
  });

  it('D1: un pedido sin elegir para quién es no se confirma (no se asume "para mí") y no deja nada', async () => {
    const ctx = await store();
    const b = body(phone().local);
    delete b.buyer.orderedFor;
    await expect(place(ctx, b)).rejects.toMatchObject({ status: 409 });
    expect(
      await prisma.commerceOrder.count({ where: { businessId: ctx.biz } }),
    ).toBe(0);
  });

  it('la espera del reenvío sale de la política del servidor; el 429 por pedido dice cuánto falta', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    const t0 = Date.now();
    const first = await claims.start(ctx.subdomain, g.token, new Date(t0));
    const silenced = await claims.start(
      ctx.subdomain,
      g.token,
      new Date(t0 + 5_000),
    );
    // Mandado o no, la respuesta es idéntica.
    expect(silenced).toEqual(first);
    expect(first.retryAfterSeconds).toBe(60);
    for (let i = 1; i < 5; i++)
      await claims.start(ctx.subdomain, g.token, new Date(t0 + i * 61_000));
    await expect(
      claims.start(ctx.subdomain, g.token, new Date(t0 + 10 * 60_000)),
    ).rejects.toMatchObject({
      status: 429,
      response: { details: { retryAfterSeconds: expect.any(Number) } },
    });
  });

  // ── Flujo ──────────────────────────────────────────────────────────────

  it('flujo: enlace válido → disponible → confirmación → código al comprador → vínculo único con comprobante; sin completar: vinculado, sello pendiente', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    const view = await claims.view(ctx.subdomain, g.token);
    expect(view).toEqual({
      state: 'AVAILABLE',
      phone: expect.stringMatching(/^\+598 9•• ••• \d{3}$/),
      completed: false,
      windowDays: 30,
    });
    expect(JSON.stringify(view)).not.toContain(g.p.e164);
    const code = await startClaim(ctx, g.token, g.p.e164);
    const r = await claims.confirm(ctx.subdomain, g.token, code);
    expect(r).toMatchObject({
      state: 'LINKED',
      receipt: expect.stringMatching(/^RC-[0-9A-Z]{8}$/),
      stamp: { status: 'PENDING' },
    });
    const order = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: g.orderId },
    });
    expect(order.customerId).not.toBeNull();
    expect(order.flikkerAccountId).not.toBeNull();
    expect(order.buyerLinkedAt).not.toBeNull();
    const claim = await prisma.commerceOrderClaim.findUniqueOrThrow({
      where: { orderId: g.orderId },
    });
    expect(claim).toMatchObject({
      customerId: order.customerId,
      flikkerAccountId: order.flikkerAccountId,
      phoneE164: g.p.e164,
      businessId: ctx.biz,
      receipt: r.receipt,
    });
    expect(await outboxOf(g.orderId, 'buyer_linked')).toBe(1);
    // Comprobante inmutable.
    await expect(
      prisma.commerceOrderClaim.update({
        where: { id: claim.id },
        data: { phoneE164: '+59899000000' },
      }),
    ).rejects.toThrow(/inmutable/);
    expect(await claims.view(ctx.subdomain, g.token)).toEqual({
      state: 'LINKED',
      stamp: { status: 'PENDING', reason: 'NOT_COMPLETED' },
    });
  });

  it('completado y pagado → reclamo → sello acreditado por C5.1 (una sola vez aunque el outbox también lo procese)', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    await completeAndPay(ctx, g.orderId);
    await drain();
    // C5.1: un invitado completado queda pendiente, esperando un vínculo.
    expect(
      await prisma.commerceLoyaltyCredit.findUniqueOrThrow({
        where: { orderId: g.orderId },
      }),
    ).toMatchObject({ status: Status.PENDING, reason: 'GUEST_ORDER' });
    expect((await claims.view(ctx.subdomain, g.token)) as Body).toMatchObject({
      completed: true,
    });
    const code = await startClaim(ctx, g.token, g.p.e164);
    const r = await claims.confirm(ctx.subdomain, g.token, code);
    expect(r.stamp).toEqual({ status: 'CREDITED', reason: 'ELIGIBLE' });
    await drain();
    const credits = await prisma.commerceLoyaltyCredit.findMany({
      where: { orderId: g.orderId },
    });
    expect(credits).toHaveLength(1);
    expect(credits[0].status).toBe(Status.CREDITED);
    expect(
      await prisma.commerceLoyaltyEntry.count({
        where: { orderId: g.orderId, type: 'CREDITED' },
      }),
    ).toBe(1);
  });

  it('caída después de vincular y antes de evaluar el sello: el worker lo acredita por el evento buyer_linked', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    await completeAndPay(ctx, g.orderId);
    await drain();
    const code = await startClaim(ctx, g.token, g.p.e164);
    const spy = jest
      .spyOn(loyalty, 'reconcileOrder')
      .mockRejectedValueOnce(new Error('caída simulada'));
    const r = await claims.confirm(ctx.subdomain, g.token, code);
    spy.mockRestore();
    expect(r).toMatchObject({ state: 'LINKED', stamp: { status: 'PENDING' } });
    // Vinculado, pero el sello todavía sin evaluar (el proceso "se cayó").
    expect(
      (
        await prisma.commerceLoyaltyCredit.findUniqueOrThrow({
          where: { orderId: g.orderId },
        })
      ).reason,
    ).toBe('GUEST_ORDER');
    await drain();
    expect(
      (
        await prisma.commerceLoyaltyCredit.findUniqueOrThrow({
          where: { orderId: g.orderId },
        })
      ).status,
    ).toBe(Status.CREDITED);
  });

  it('reintento después de una falla de la API a mitad del vínculo: nada quedó a medias y con un código nuevo se completa', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    const code = await startClaim(ctx, g.token, g.p.e164);
    const spy = jest
      .spyOn(prisma, '$transaction')
      .mockRejectedValueOnce(new Error('conexión perdida'));
    await expect(claims.confirm(ctx.subdomain, g.token, code)).rejects.toThrow(
      'conexión perdida',
    );
    spy.mockRestore();
    const order = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: g.orderId },
    });
    expect(order.customerId).toBeNull();
    expect(
      await prisma.commerceOrderClaim.count({ where: { orderId: g.orderId } }),
    ).toBe(0);
    // El código ya se usó: se pide otro (pasada la espera entre envíos).
    const later = new Date(Date.now() + 2 * 60_000);
    const again = await startClaim(ctx, g.token, g.p.e164, later);
    expect(again).not.toBe(code);
    expect(
      (await claims.confirm(ctx.subdomain, g.token, again, later)).state,
    ).toBe('LINKED');
  });

  // ── Regalos y terceros ─────────────────────────────────────────────────

  it('regalo sin celular propio: no se puede reclamar y el código NUNCA va al destinatario', async () => {
    const ctx = await store();
    const recipient = phone();
    const { order } = await place(ctx, forOther(recipient.local));
    const token = tokenOf(order.id);
    expect(await claims.view(ctx.subdomain, token)).toEqual({
      state: 'NOT_ELIGIBLE',
      reason: 'NO_PURCHASER_PHONE',
    });
    const before = sender.sent.length;
    await expect(claims.start(ctx.subdomain, token)).rejects.toMatchObject({
      response: {
        code: 'CLAIM_NOT_AVAILABLE',
        details: { state: 'NOT_ELIGIBLE' },
      },
    });
    expect(sender.sent.length).toBe(before);
  });

  it('regalo con celular propio: el código va a quien compró; el destinatario (con el enlace y su propio código de la tienda) no puede reclamar', async () => {
    const ctx = await store();
    const me = phone();
    const recipient = phone();
    const { order } = await place(ctx, forOther(recipient.local, me.local));
    const token = tokenOf(order.id);
    const code = await startClaim(ctx, token, me.e164);
    expect(sender.lastCodeFor(recipient.e164) ?? null).toBeNull();
    // El destinatario consigue un código de login de la tienda con SU celular: no sirve acá.
    const rec = await login(ctx, recipient);
    const recipientCode = rec ? sender.lastCodeFor(recipient.e164)! : '';
    await expect(
      claims.confirm(ctx.subdomain, token, recipientCode),
    ).rejects.toMatchObject({
      response: { code: expect.stringMatching(/^CODE_/) },
    });
    const r = await claims.confirm(ctx.subdomain, token, code);
    expect(r.state).toBe('LINKED');
    const linked = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    const buyerCustomer = await prisma.customer.findUniqueOrThrow({
      where: { id: linked.customerId! },
    });
    expect(buyerCustomer.phoneE164).toBe(me.e164);
    // El nombre del pedido era el de quien recibe: no se le pone al comprador.
    expect(buyerCustomer.name).not.toBe('Bruno (recibe)');
  });

  it('pedido anterior a C5.4 (comprador ambiguo): nunca se reclama solo', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    // Simula un pedido viejo: sin declaración (el trigger se saltea solo en esta sesión).
    await prisma.$transaction([
      prisma.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
      prisma.$executeRawUnsafe(
        `UPDATE commerce_orders SET ordered_for = NULL, purchaser_phone_e164 = NULL WHERE id = '${g.orderId}'`,
      ),
    ]);
    expect(await claims.view(ctx.subdomain, g.token)).toEqual({
      state: 'NOT_ELIGIBLE',
      reason: 'LEGACY',
    });
    await expect(claims.start(ctx.subdomain, g.token)).rejects.toMatchObject({
      response: { details: { state: 'NOT_ELIGIBLE', reason: 'LEGACY' } },
    });
  });

  // ── Acceso ─────────────────────────────────────────────────────────────

  it('token inválido, de otra tienda o de un pedido de prueba: igual que inexistente; el número de pedido nunca sirve', async () => {
    const a = await store();
    const b = await store();
    const g = await guestOrder(a);
    const order = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: g.orderId },
    });
    for (const [sub, token] of [
      [a.subdomain, 'x'.repeat(43)],
      [a.subdomain, String(order.number)],
      [a.subdomain, tokenOf(randomUUID())],
      [b.subdomain, g.token],
    ]) {
      await expect(claims.view(sub, token)).rejects.toMatchObject({
        status: 404,
      });
      await expect(claims.start(sub, token)).rejects.toMatchObject({
        status: 404,
      });
    }
    const { order: test } = await place(
      a,
      body(phone().local),
      undefined,
      'preview',
    );
    await expect(
      claims.view(a.subdomain, tokenOf(test.id)),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('HTTP: el cuerpo no puede traer un teléfono; la confirmación explícita es obligatoria', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    const base = `/public/stores/${ctx.subdomain}/orders/${g.token}/claim`;
    const view = await http().get(base).expect(200);
    expect(view.headers['cache-control']).toBe('private, no-store');
    await http().post(`${base}/start`).send({}).expect(400);
    await http().post(`${base}/start`).send({ confirm: false }).expect(400);
    await http()
      .post(`${base}/start`)
      .send({ confirm: true, phone: '099999999' })
      .expect(400);
    await http().post(`${base}/start`).send({ confirm: true }).expect(200);
    await http().post(`${base}/confirm`).send({ code: '12345' }).expect(400);
    await http()
      .post(`${base}/confirm`)
      .send({ code: '123456', phone: '099999999' })
      .expect(400);
  });

  it('pedido ya vinculado (comprado con sesión, o reclamado): nadie más lo puede reclamar aunque tenga el enlace', async () => {
    const ctx = await store();
    const s = await login(ctx);
    const { order } = await place(ctx, body(s.phone.local), s.token);
    await expect(
      claims.start(ctx.subdomain, tokenOf(order.id)),
    ).rejects.toMatchObject({
      response: { details: { state: 'LINKED' } },
    });
    const g = await guestOrder(ctx);
    const code = await startClaim(ctx, g.token, g.p.e164);
    await claims.confirm(ctx.subdomain, g.token, code);
    await expect(
      claims.confirm(ctx.subdomain, g.token, code),
    ).rejects.toMatchObject({
      response: { details: { state: 'LINKED' } },
    });
    await expect(claims.start(ctx.subdomain, g.token)).rejects.toMatchObject({
      response: { details: { state: 'LINKED' } },
    });
  });

  // ── Código ─────────────────────────────────────────────────────────────

  it('código incorrecto, agotado y vencido; código de login de la tienda o de Mi Flikker no sirve, y el del reclamo no abre sesión', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    const code = await startClaim(ctx, g.token, g.p.e164);
    const wrong = code === '000000' ? '111111' : '000000';
    await expect(
      claims.confirm(ctx.subdomain, g.token, wrong),
    ).rejects.toMatchObject({
      response: { code: 'CODE_INVALID' },
    });
    await expect(
      claims.confirm(
        ctx.subdomain,
        g.token,
        code,
        new Date(Date.now() + 11 * 60_000),
      ),
    ).rejects.toMatchObject({ response: { code: 'CODE_EXPIRED' } });
    // El código del reclamo no sirve para entrar a la tienda ni a Mi Flikker.
    expect(
      await verifications.verifyForStore(g.p.e164, ctx.storeId, code),
    ).toBe(false);
    expect(await verifications.verify(g.p.e164, code)).toBe(false);
    for (let i = 0; i < 4; i++) {
      await claims
        .confirm(ctx.subdomain, g.token, wrong)
        .catch(() => undefined);
    }
    await expect(
      claims.confirm(ctx.subdomain, g.token, code),
    ).rejects.toMatchObject({
      response: { code: 'CODE_EXPIRED' },
    });
  });

  it('el código pedido para OTRO pedido del mismo comprador no sirve', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    const other = await guestOrder(ctx, g.p);
    const otherCode = await startClaim(ctx, other.token, g.p.e164);
    await expect(
      claims.confirm(ctx.subdomain, g.token, otherCode),
    ).rejects.toMatchObject({ response: { code: 'CODE_EXPIRED' } });
    expect(
      (await claims.confirm(ctx.subdomain, other.token, otherCode)).state,
    ).toBe('LINKED');
  });

  it('límites: 5 códigos por pedido por hora (429); por teléfono, en silencio (misma respuesta, sin código nuevo)', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    for (let i = 0; i < 5; i++) {
      await claims.start(
        ctx.subdomain,
        g.token,
        new Date(Date.now() + (i + 1) * 61_000),
      );
    }
    expect(
      await prisma.flikkerAccountVerification.count({
        where: { orderId: g.orderId },
      }),
    ).toBe(5);
    await expect(
      claims.start(ctx.subdomain, g.token, new Date(Date.now() + 7 * 61_000)),
    ).rejects.toMatchObject({ status: 429 });
    // Otro pedido del mismo celular: el límite por teléfono ya se alcanzó → misma respuesta, sin código.
    const other = await guestOrder(ctx, g.p);
    const before = sender.sent.length;
    expect(
      await claims.start(
        ctx.subdomain,
        other.token,
        new Date(Date.now() + 8 * 61_000),
      ),
    ).toMatchObject({ sent: true });
    expect(sender.sent.length).toBe(before);
  });

  it('códigos reales de login (tienda y Mi Flikker) del MISMO celular no sirven para reclamar, y siguen sirviendo en su ámbito', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    const at = (min: number) => new Date(Date.now() + min * 60_000);
    const storeCode = (
      await verifications.startForStore(g.p.e164, ctx.storeId, at(0))
    ).code!;
    const centralCode = (await verifications.start(g.p.e164, at(2))).code!;
    // Con un código de reclamo vigente a la vez: igual se rechazan.
    const claimCode = await startClaim(ctx, g.token, g.p.e164, at(4));
    for (const c of [storeCode, centralCode]) {
      if (c === claimCode) continue;
      await expect(
        claims.confirm(ctx.subdomain, g.token, c, at(4)),
      ).rejects.toMatchObject({ response: { code: 'CODE_INVALID' } });
    }
    expect(
      await verifications.verifyForStore(
        g.p.e164,
        ctx.storeId,
        storeCode,
        at(4),
      ),
    ).toBe(true);
    expect(await verifications.verify(g.p.e164, centralCode, at(4))).toBe(true);
    expect(
      (await claims.confirm(ctx.subdomain, g.token, claimCode, at(4))).state,
    ).toBe('LINKED');
  });

  it('devolución confirmada DESPUÉS del reclamo: el sello se revierte y el vínculo queda', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    await completeAndPay(ctx, g.orderId);
    await drain();
    const code = await startClaim(ctx, g.token, g.p.e164);
    expect(
      (await claims.confirm(ctx.subdomain, g.token, code)).stamp.status,
    ).toBe('CREDITED');
    await prisma.commerceOrder.update({
      where: { id: g.orderId },
      data: { paymentStatus: 'REFUNDED' },
    });
    await prisma.$transaction(async (tx) => {
      const o = await tx.commerceOrder.findUniqueOrThrow({
        where: { id: g.orderId },
      });
      await recordOrderEvent(tx, o, {
        type: 'refund_completed',
        actorType: 'STAFF',
      });
    });
    await drain();
    expect(await claims.view(ctx.subdomain, g.token)).toMatchObject({
      state: 'LINKED',
      stamp: { status: 'REVERSED' },
    });
  });

  // ── Concurrencia ───────────────────────────────────────────────────────

  it('diez confirmaciones simultáneas con el código correcto: un solo vínculo, un comprobante, un Customer', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    const code = await startClaim(ctx, g.token, g.p.e164);
    const settled = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        claims.confirm(ctx.subdomain, g.token, code),
      ),
    );
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(
      await prisma.commerceOrderClaim.count({ where: { orderId: g.orderId } }),
    ).toBe(1);
    expect(
      await prisma.customer.count({
        where: { businessId: ctx.biz, phoneE164: g.p.e164 },
      }),
    ).toBe(1);
    expect(await outboxOf(g.orderId, 'buyer_linked')).toBe(1);
  });

  it('dos pedidos del mismo comprador reclamados a la vez: un solo Customer y una sola cuenta', async () => {
    const ctx = await store();
    const a = await guestOrder(ctx);
    const b = await guestOrder(ctx, a.p);
    const codeA = await startClaim(ctx, a.token, a.p.e164);
    const later = new Date(Date.now() + 2 * 60_000);
    const codeB = await startClaim(ctx, b.token, a.p.e164, later);
    await Promise.all([
      claims.confirm(ctx.subdomain, a.token, codeA, later),
      claims.confirm(ctx.subdomain, b.token, codeB, later),
    ]);
    expect(
      await prisma.customer.count({
        where: { businessId: ctx.biz, phoneE164: a.p.e164 },
      }),
    ).toBe(1);
    expect(
      await prisma.flikkerAccount.count({ where: { phoneE164: a.p.e164 } }),
    ).toBe(1);
  });

  // ── Plazo, estados y reembolsos ────────────────────────────────────────

  it('plazo: 30 días desde completedAt; vencer entre el inicio y la confirmación rechaza (decide la hora de la confirmación)', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    await completeAndPay(ctx, g.orderId);
    await drain();
    const completedAt = new Date(Date.now() - 30 * 86_400_000 + 60 * 60_000);
    await prisma.commerceOrder.update({
      where: { id: g.orderId },
      data: { completedAt },
    });
    const code = await startClaim(ctx, g.token, g.p.e164);
    const afterWindow = new Date(
      completedAt.getTime() + 30 * 86_400_000 + 1000,
    );
    await expect(
      claims.confirm(ctx.subdomain, g.token, code, afterWindow),
    ).rejects.toMatchObject({ response: { details: { state: 'EXPIRED' } } });
    expect(await claims.view(ctx.subdomain, g.token, afterWindow)).toEqual({
      state: 'EXPIRED',
    });
    expect(
      (
        await prisma.commerceOrder.findUniqueOrThrow({
          where: { id: g.orderId },
        })
      ).customerId,
    ).toBeNull();
  });

  it('compra reembolsada: se puede vincular, pero no suma sello', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    await completeAndPay(ctx, g.orderId);
    await prisma.commerceOrder.update({
      where: { id: g.orderId },
      data: { paymentStatus: 'REFUNDED' },
    });
    await drain();
    const code = await startClaim(ctx, g.token, g.p.e164);
    const r = await claims.confirm(ctx.subdomain, g.token, code);
    expect(r).toMatchObject({
      state: 'LINKED',
      stamp: { status: 'NOT_ELIGIBLE' },
    });
  });

  it('compra cancelada: no se reclama', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    const o = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: g.orderId },
    });
    await http()
      .post(`/commerce/orders/${g.orderId}/actions`)
      .set(ctx.h)
      .send({ action: 'REJECT', version: o.version, reason: 'OUT_OF_STOCK' })
      .expect(200);
    const st = (
      await prisma.commerceOrder.findUniqueOrThrow({ where: { id: g.orderId } })
    ).status;
    expect(['REJECTED', 'CANCELLED']).toContain(st);
    expect(await claims.view(ctx.subdomain, g.token)).toEqual({
      state: 'NOT_ELIGIBLE',
      reason: 'CLOSED',
    });
  });

  // ── Identidad ──────────────────────────────────────────────────────────

  it('una sesión de tienda abierta de OTRA persona (o revocada) no cambia nada: el vínculo es con el celular declarado', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    const other = await login(ctx);
    await auth.logout(ctx.subdomain, other.token);
    const code = await startClaim(ctx, g.token, g.p.e164);
    await claims.confirm(ctx.subdomain, g.token, code);
    const order = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: g.orderId },
    });
    const account = await prisma.flikkerAccount.findUniqueOrThrow({
      where: { id: order.flikkerAccountId! },
    });
    expect(account.phoneE164).toBe(g.p.e164);
  });

  it('aislamiento entre negocios: un cliente con el mismo celular en OTRO negocio no se toca', async () => {
    const a = await store();
    const b = await store();
    const g = await guestOrder(a);
    const elsewhere = await prisma.customer.create({
      data: { businessId: b.biz, name: 'Otro negocio', phoneE164: g.p.e164 },
    });
    const code = await startClaim(a, g.token, g.p.e164);
    await claims.confirm(a.subdomain, g.token, code);
    const order = await prisma.commerceOrder.findUniqueOrThrow({
      where: { id: g.orderId },
    });
    const customer = await prisma.customer.findUniqueOrThrow({
      where: { id: order.customerId! },
    });
    expect(customer.businessId).toBe(a.biz);
    expect(
      (await prisma.customer.findUniqueOrThrow({ where: { id: elsewhere.id } }))
        .flikkerAccountId,
    ).toBeNull();
  });

  it('sin envío de códigos (como en producción hoy): el reclamo no existe, pero un enlace inválido sigue siendo 404', async () => {
    const ctx = await store();
    const g = await guestOrder(ctx);
    process.env.COMMERCE_LOCAL_PUBLIC_CART = '0';
    try {
      expect(await claims.view(ctx.subdomain, g.token)).toEqual({
        state: 'UNAVAILABLE',
      });
      await expect(claims.start(ctx.subdomain, g.token)).rejects.toMatchObject({
        response: { details: { state: 'UNAVAILABLE' } },
      });
      await expect(
        claims.view(ctx.subdomain, 'x'.repeat(43)),
      ).rejects.toMatchObject({ status: 404 });
    } finally {
      process.env.COMMERCE_LOCAL_PUBLIC_CART = '1';
    }
  });
});
