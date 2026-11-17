import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  Logger,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { ExperienceVersion, MembershipRole } from '@prisma/client';
import { randomBytes } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { HttpExceptionFilter } from '../../../common/filters/http-exception.filter';
import { AuditService } from '../../../common/services/audit.service';
import { PrismaModule } from '../../../prisma/prisma.module';
import { PrismaService } from '../../../prisma/prisma.service';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import {
  createTestBusiness,
  createTestMembership,
  createTestUser,
  makeTestSuffix,
} from '../../reviews/reviews.test-helpers';
import { CommercePaymentsModule } from './commerce-payments.module';
import {
  CredentialCipher,
  CredentialDecryptError,
  tokenAad,
} from './credential-cipher';
import { MercadoPagoAccountsService } from './mp-accounts.service';
import { MP_CONFIG, mpConfigFromEnv, type MpConfig } from './mp-config';
import {
  MP_OAUTH_CLIENT,
  SimulatedMercadoPagoOAuthClient,
  type MpTokenSet,
} from './mp-oauth.client';

/**
 * C4.1 — Vinculación de cuentas de Mercado Pago contra Postgres real y el
 * proveedor OAuth SIMULADO. Esto NO valida el OAuth real de Mercado Pago.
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
      isPlatformAdmin: req.headers['x-test-admin'] === '1',
    };
    return true;
  }
}

// Claves aleatorias generadas en cada corrida: no existen fuera de este proceso.
const hex = () => randomBytes(32).toString('hex');
const K1 = hex();
const K2 = hex();
const testEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: 'test',
  COMMERCE_MP_MODE: 'simulated',
  COMMERCE_MP_TOKEN_KEYS: `k1:${K1}`,
  COMMERCE_MP_TOKEN_KEY_ID: 'k1',
  ...extra,
});

describe('Flikker Commerce — cuentas de Mercado Pago (C4.1, integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let accounts: MercadoPagoAccountsService;
  let audit: AuditService;
  const client = new SimulatedMercadoPagoOAuthClient();
  const config: MpConfig = mpConfigFromEnv(testEnv());
  const s = makeTestSuffix();
  const users: string[] = [];
  const businesses: string[] = [];
  const http = () => request(app.getHttpServer());
  const MP = '/commerce/payments/mercadopago';

  // Todo token emitido por el simulador, para buscarlo donde no debe estar.
  const issued: string[] = [];
  const logged: string[] = [];
  for (const fn of ['exchangeCode', 'refresh'] as const) {
    const orig = client[fn].bind(client) as (
      ...a: unknown[]
    ) => Promise<MpTokenSet>;
    (client as unknown as Record<string, unknown>)[fn] = async (
      ...a: unknown[]
    ) => {
      const t = await orig(...a);
      issued.push(t.accessToken, t.refreshToken ?? '');
      return t;
    };
  }

  interface Ctx {
    biz: string;
    owner: string;
    h: Record<string, string>;
  }
  async function biz(label: string): Promise<Ctx> {
    const b = await createTestBusiness(prisma, `${s}-${label}`);
    await prisma.business.update({
      where: { id: b.id },
      data: { experienceVersion: ExperienceVersion.CHECKIN_V2 },
    });
    businesses.push(b.id);
    const u = await createTestUser(prisma, `${s}-${label}-o`);
    users.push(u.id);
    await createTestMembership(prisma, u.id, b.id, MembershipRole.OWNER);
    return {
      biz: b.id,
      owner: u.id,
      h: { 'x-test-user-id': u.id, 'x-business-id': b.id },
    };
  }
  async function member(ctx: Ctx, role: MembershipRole, label: string) {
    const u = await createTestUser(prisma, `${s}-${label}`);
    users.push(u.id);
    await createTestMembership(prisma, u.id, ctx.biz, role);
    return { 'x-test-user-id': u.id, 'x-business-id': ctx.biz };
  }
  /** Inicia la vinculación y devuelve state + code que el "consentimiento" simulado puso en la URL. */
  async function start(h: Record<string, string>) {
    const res = await http().post(`${MP}/connect`).set(h).expect(200);
    const url = new URL(res.body.authorizationUrl as string);
    return {
      state: url.searchParams.get('state')!,
      code: url.searchParams.get('code')!,
      url,
    };
  }
  async function connect(ctx: Ctx, seller?: string, status = 200) {
    const st = await start(ctx.h);
    let code = st.code;
    if (seller) {
      // Como si en Mercado Pago autorizara ESA cuenta, en el mismo intento
      // (mismo code_challenge PKCE que el código original).
      code = client.issueCode(seller);
      bindSameChallenge(st.code, code);
    }
    return http()
      .post(`${MP}/callback`)
      .set(ctx.h)
      .send({ state: st.state, code })
      .expect(status);
  }
  function bindSameChallenge(from: string, to: string) {
    const grants = (
      client as unknown as { codes: Map<string, { codeChallenge?: string }> }
    ).codes;
    const ch = grants.get(from)?.codeChallenge;
    if (ch) client.bindChallenge(to, ch);
  }
  const row = (businessId: string) =>
    prisma.commerceMpConnection.findUnique({
      where: { businessId_environment: { businessId, environment: 'TEST' } },
    });

  beforeAll(async () => {
    for (const level of ['log', 'error', 'warn', 'debug', 'verbose'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          logged.push(args.map(String).join(' '));
        });
    }
    const moduleRef = await Test.createTestingModule({
      imports: [
        PrismaModule,
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100_000 }]),
        CommercePaymentsModule,
      ],
    })
      .overrideGuard(JwtGuard)
      .useClass(FakeJwtGuard)
      .overrideProvider(MP_CONFIG)
      .useValue(config)
      .overrideProvider(MP_OAUTH_CLIENT)
      .useValue(client)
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
    accounts = moduleRef.get(MercadoPagoAccountsService);
    audit = moduleRef.get(AuditService);
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
    await prisma.commerceMpConnection.deleteMany({ where });
    await prisma.commerceMpOAuthState.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.membership.deleteMany({ where });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
    jest.restoreAllMocks();
  });

  // ── Vinculación ────────────────────────────────────────────────────────

  it('no conectado → conectando → conectado: la cuenta es la que dice Mercado Pago y no hay secretos en la respuesta', async () => {
    const ctx = await biz('ok');
    const initial = await http().get(MP).set(ctx.h).expect(200);
    expect(initial.body).toMatchObject({
      available: true,
      mode: 'SIMULATED',
      environment: 'TEST',
      status: 'NOT_CONNECTED',
      account: null,
      checkoutEnabled: false,
      oauthVerified: false,
    });

    const st = await start(ctx.h);
    expect(st.url.pathname).toBe(
      '/dashboard/commerce/pagos/mercadopago/callback',
    );
    expect((await http().get(MP).set(ctx.h).expect(200)).body.status).toBe(
      'CONNECTING',
    );

    const res = await http()
      .post(`${MP}/callback`)
      .set(ctx.h)
      .send({ state: st.state, code: st.code })
      .expect(200);
    expect(res.body.result).toBe('CONNECTED');
    expect(res.body.view).toMatchObject({
      status: 'CONNECTED',
      account: { siteId: 'MLU' },
    });
    expect(res.body.view.account.emailMasked).toMatch(/^v•+@example\.test$/);
    const text = JSON.stringify(res.body);
    for (const t of issued.filter(Boolean)) expect(text).not.toContain(t);
    expect(text).not.toMatch(/APP_USR|TG-|access_token|refresh|publicKey/i);

    // En la base solo cifrado, con la clave activa.
    const r = (await row(ctx.biz))!;
    expect(r.status).toBe('CONNECTED');
    expect(r.encKeyId).toBe('k1');
    expect(r.accessTokenEnc).toMatch(/^v1\.k1\./);
    for (const t of issued.filter(Boolean)) {
      expect(r.accessTokenEnc).not.toContain(t);
      expect(r.refreshTokenEnc).not.toContain(t);
    }
    const audits = await prisma.auditLog.findMany({
      where: { businessId: ctx.biz },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual([
      'commerce.mercadopago.connect_started',
      'commerce.mercadopago.connected',
    ]);
  });

  it('rechazo en Mercado Pago: queda sin conectar y el state no se puede volver a usar', async () => {
    const ctx = await biz('deny');
    const st = await start(ctx.h);
    const res = await http()
      .post(`${MP}/callback`)
      .set(ctx.h)
      .send({ state: st.state, error: 'access_denied' })
      .expect(200);
    expect(res.body).toMatchObject({
      result: 'DENIED',
      view: { status: 'NOT_CONNECTED' },
    });
    const again = await http()
      .post(`${MP}/callback`)
      .set(ctx.h)
      .send({ state: st.state, code: st.code })
      .expect(409);
    expect(again.body.code).toBe('STATE_REUSED');
    expect(await row(ctx.biz)).toBeNull();
  });

  it('state inválido, reutilizado, vencido, de otro usuario o de otro negocio: rechazado', async () => {
    const a = await biz('stA');
    const b = await biz('stB');
    const adminA = await member(a, MembershipRole.ADMIN, 'stA-admin');

    const bogus = await http()
      .post(`${MP}/callback`)
      .set(a.h)
      .send({ state: 'x'.repeat(43), code: 'TG-nada' })
      .expect(403);
    expect(bogus.body.code).toBe('STATE_INVALID');

    const st = await start(a.h);
    // Otro usuario del MISMO negocio no puede terminar la vinculación que empezó el dueño.
    expect(
      (
        await http()
          .post(`${MP}/callback`)
          .set(adminA)
          .send({ state: st.state, code: st.code })
          .expect(403)
      ).body.code,
    ).toBe('STATE_INVALID');
    // Ni el dueño de otro negocio (sustitución de cuenta entre comercios).
    expect(
      (
        await http()
          .post(`${MP}/callback`)
          .set(b.h)
          .send({ state: st.state, code: st.code })
          .expect(403)
      ).body.code,
    ).toBe('STATE_INVALID');
    // El intento legítimo sigue sirviendo después de esos rechazos.
    await http()
      .post(`${MP}/callback`)
      .set(a.h)
      .send({ state: st.state, code: st.code })
      .expect(200);
    expect(
      (
        await http()
          .post(`${MP}/callback`)
          .set(a.h)
          .send({ state: st.state, code: st.code })
          .expect(409)
      ).body.code,
    ).toBe('STATE_REUSED');

    const old = await start(b.h);
    await prisma.commerceMpOAuthState.updateMany({
      where: { businessId: b.biz, consumedAt: null },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(
      (
        await http()
          .post(`${MP}/callback`)
          .set(b.h)
          .send({ state: old.state, code: old.code })
          .expect(409)
      ).body.code,
    ).toBe('STATE_EXPIRED');
    expect(await row(b.biz)).toBeNull();
    const rejected = await prisma.auditLog.count({
      where: {
        businessId: a.biz,
        action: 'commerce.mercadopago.callback_rejected',
      },
    });
    expect(rejected).toBeGreaterThanOrEqual(2);
  });

  it('dos callbacks simultáneos con el mismo state: vincula uno solo', async () => {
    const ctx = await biz('race');
    const st = await start(ctx.h);
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        http()
          .post(`${MP}/callback`)
          .set(ctx.h)
          .send({ state: st.state, code: st.code }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(
      results
        .filter((r) => r.status === 409)
        .every((r) => r.body.code === 'STATE_REUSED'),
    ).toBe(true);
    expect(
      await prisma.commerceMpConnection.count({
        where: { businessId: ctx.biz },
      }),
    ).toBe(1);
  });

  it('PKCE: un código canjeado con otro code_verifier no vincula', async () => {
    const ctx = await biz('pkce');
    const st = await start(ctx.h);
    const foreign = client.issueCode('SIM-PKCE-1');
    client.bindChallenge(foreign, 'challenge-de-otro-intento');
    const res = await http()
      .post(`${MP}/callback`)
      .set(ctx.h)
      .send({ state: st.state, code: foreign })
      .expect(502);
    expect(res.body.code).toBe('PROVIDER_ERROR');
    expect(await row(ctx.biz)).toBeNull();
  });

  it('una cuenta de Mercado Pago no se asocia a dos negocios; tras desvincularla, sí', async () => {
    const a = await biz('dupA');
    const b = await biz('dupB');
    await connect(a, 'SIM-SHARED-1', 200);
    const res = await connect(b, 'SIM-SHARED-1', 409);
    expect(res.body.code).toBe('ACCOUNT_LINKED_ELSEWHERE');
    expect(await row(b.biz)).toBeNull();
    await http().post(`${MP}/disconnect`).set(a.h).expect(200);
    await connect(b, 'SIM-SHARED-1', 200);
    expect((await row(b.biz))!.mpUserId).toBe('SIM-SHARED-1');
  });

  it('sustitución: un negocio vinculado no cambia de cuenta sin desconectar; la misma cuenta reconecta', async () => {
    const ctx = await biz('swap');
    await connect(ctx, 'SIM-SWAP-A', 200);
    const other = await connect(ctx, 'SIM-SWAP-B', 409);
    expect(other.body.code).toBe('ACCOUNT_DIFFERENT');
    expect((await row(ctx.biz))!.mpUserId).toBe('SIM-SWAP-A');
    const same = await connect(ctx, 'SIM-SWAP-A', 200);
    expect(same.body.result).toBe('RECONNECTED');
  });

  // ── Permisos y aislamiento ─────────────────────────────────────────────

  it('solo OWNER/ADMIN; nadie lee ni opera la cuenta de otro negocio', async () => {
    const a = await biz('permA');
    const b = await biz('permB');
    await connect(a, 'SIM-PERM-A', 200);
    const staff = await member(a, MembershipRole.OPERATOR, 'permA-staff');
    await http().get(MP).set(staff).expect(403);
    await http().post(`${MP}/connect`).set(staff).expect(403);
    await http().post(`${MP}/disconnect`).set(staff).expect(403);
    // Dueño de B apuntando al negocio A: el TenantGuard lo frena.
    const cross = { 'x-test-user-id': b.owner, 'x-business-id': a.biz };
    await http().get(MP).set(cross).expect(403);
    await http().post(`${MP}/disconnect`).set(cross).expect(403);
    expect((await row(a.biz))!.status).toBe('CONNECTED');
    // B no tiene credenciales; y el token cifrado de A copiado a otra fila no descifra (AAD).
    await expect(accounts.credentialsFor(b.biz)).rejects.toMatchObject({
      status: 'NOT_CONNECTED',
    });
    const ra = (await row(a.biz))!;
    expect(() =>
      config.cipher!.decrypt(
        ra.accessTokenEnc!,
        tokenAad('otra-fila', 'access', 'TEST'),
      ),
    ).toThrow(CredentialDecryptError);
    expect(() =>
      config.cipher!.decrypt(
        ra.accessTokenEnc!,
        tokenAad(ra.id, 'access', 'PRODUCTION'),
      ),
    ).toThrow(CredentialDecryptError);
    expect(() =>
      config.cipher!.decrypt(
        ra.accessTokenEnc!,
        tokenAad(ra.id, 'refresh', 'TEST'),
      ),
    ).toThrow(CredentialDecryptError);
    const creds = await accounts.credentialsFor(a.biz);
    expect(creds).toMatchObject({
      mpUserId: 'SIM-PERM-A',
      environment: 'TEST',
    });
    expect(client.isAccessValid(creds.accessToken)).toBe(true);
  });

  it('entornos separados: producción no ve la cuenta de pruebas y exige credenciales productivas', async () => {
    const ctx = await biz('envs');
    await connect(ctx, 'SIM-ENV-1', 200);
    const prodConfig: MpConfig = { ...config, environment: 'PRODUCTION' };
    const prod = new MercadoPagoAccountsService(
      prisma,
      audit,
      prodConfig,
      client,
    );
    expect((await prod.view(ctx.biz)).status).toBe('NOT_CONNECTED');
    await expect(prod.credentialsFor(ctx.biz)).rejects.toMatchObject({
      status: 'NOT_CONNECTED',
    });
    // Un vendedor que autoriza con credenciales de prueba no entra en producción.
    const { authorizationUrl } = await prod.start(ctx.biz, ctx.owner);
    const st = new URL(authorizationUrl).searchParams.get('state')!;
    const testCode = client.issueCode('SIM-ENV-1');
    const testOnly = { ...prodConfig, testToken: true };
    const prodTestToken = new MercadoPagoAccountsService(
      prisma,
      audit,
      testOnly,
      client,
    );
    await expect(
      prodTestToken.complete(ctx.biz, ctx.owner, { state: st, code: testCode }),
    ).rejects.toMatchObject({ response: { code: 'ENVIRONMENT_MISMATCH' } });
    expect(
      await prisma.commerceMpConnection.count({
        where: { businessId: ctx.biz, environment: 'PRODUCTION' },
      }),
    ).toBe(0);
    // La configuración real se niega a operar producción sin habilitación explícita.
    expect(
      mpConfigFromEnv(testEnv({ COMMERCE_MP_ENVIRONMENT: 'production' })),
    ).toMatchObject({ available: false, reason: 'PRODUCTION_NOT_ENABLED' });
  });

  // ── Renovación, vencimiento y revocación ───────────────────────────────

  it('credenciales vencidas: se ven como vencidas y el barrido las renueva', async () => {
    const ctx = await biz('exp');
    await connect(ctx, 'SIM-EXP-1', 200);
    const before = (await row(ctx.biz))!;
    await prisma.commerceMpConnection.update({
      where: { id: before.id },
      data: { accessTokenExpiresAt: new Date(Date.now() - 60_000) },
    });
    expect((await http().get(MP).set(ctx.h).expect(200)).body.status).toBe(
      'EXPIRED',
    );
    await accounts.refreshDue();
    const after = (await row(ctx.biz))!;
    expect(after.status).toBe('CONNECTED');
    expect(after.credentialVersion).toBeGreaterThan(before.credentialVersion);
    expect(after.accessTokenEnc).not.toBe(before.accessTokenEnc);
    expect(after.accessTokenExpiresAt!.getTime()).toBeGreaterThan(
      Date.now() + 100 * 86_400_000,
    );
  });

  it('renovaciones simultáneas (varias instancias): un solo canje del refresh token', async () => {
    const ctx = await biz('conc');
    await connect(ctx, 'SIM-CONC-1', 200);
    const r = (await row(ctx.biz))!;
    client.setDelay(150);
    const calls = client.refreshCalls;
    try {
      const results = await Promise.all(
        Array.from({ length: 6 }, () => accounts.refresh(r.id)),
      );
      expect(results.filter((x) => x === 'REFRESHED')).toHaveLength(1);
      expect(results.filter((x) => x === 'IN_PROGRESS')).toHaveLength(5);
    } finally {
      client.setDelay(0);
    }
    expect(client.refreshCalls - calls).toBe(1);
    // Y el refresh token guardado es el nuevo (el viejo ya no vale en el proveedor).
    expect(await accounts.refresh(r.id)).toBe('REFRESHED');
    expect((await row(ctx.biz))!.status).toBe('CONNECTED');
  });

  it('autorización revocada en Mercado Pago: requiere reconexión y se borran los tokens', async () => {
    const ctx = await biz('rev');
    await connect(ctx, 'SIM-REV-1', 200);
    client.revoke('SIM-REV-1');
    expect(await accounts.refresh((await row(ctx.biz))!.id)).toBe(
      'REAUTH_REQUIRED',
    );
    const r = (await row(ctx.biz))!;
    expect(r).toMatchObject({
      status: 'REAUTH_REQUIRED',
      accessTokenEnc: null,
      refreshTokenEnc: null,
      lastErrorCode: 'REFRESH_REJECTED',
    });
    const view = (await http().get(MP).set(ctx.h).expect(200)).body;
    expect(view).toMatchObject({
      status: 'REAUTH_REQUIRED',
      lastError: { code: 'REFRESH_REJECTED' },
      account: { mpUserId: 'SIM-REV-1' },
    });
    await expect(accounts.credentialsFor(ctx.biz)).rejects.toMatchObject({
      status: 'REAUTH_REQUIRED',
    });

    // Aviso de desvinculación (C4.3) / 401 al usar el token (C4.2): mismo resultado.
    const other = await biz('rev2');
    await connect(other, 'SIM-REV-2', 200);
    expect(await accounts.markRevoked('SIM-REV-2', 'APP_UNLINKED')).toBe(1);
    expect((await row(other.biz))!.status).toBe('REAUTH_REQUIRED');
    expect(
      await prisma.auditLog.count({
        where: {
          businessId: other.biz,
          action: 'commerce.mercadopago.reauth_required',
        },
      }),
    ).toBe(1);
  });

  it('errores del proveedor: caído al renovar = reintento sin perder la conexión; caído al vincular = 502 sin vincular', async () => {
    const ctx = await biz('down');
    await connect(ctx, 'SIM-DOWN-1', 200);
    const r = (await row(ctx.biz))!;
    client.failNext(1);
    expect(await accounts.refresh(r.id)).toBe('RETRY_LATER');
    expect((await row(ctx.biz))!).toMatchObject({
      status: 'CONNECTED',
      refreshFailures: 1,
      lastErrorCode: 'REFRESH_PROVIDER_UNAVAILABLE',
      refreshLeaseUntil: null,
    });
    expect(await accounts.refresh(r.id)).toBe('REFRESHED');

    const fresh = await biz('down2');
    const st = await start(fresh.h);
    client.failNext(1);
    expect(
      (
        await http()
          .post(`${MP}/callback`)
          .set(fresh.h)
          .send({ state: st.state, code: st.code })
          .expect(502)
      ).body.code,
    ).toBe('PROVIDER_UNAVAILABLE');
    expect(await row(fresh.biz)).toBeNull();
  });

  it('falla de la base al guardar: no queda nada a medias y se puede reintentar', async () => {
    const ctx = await biz('dbfail');
    const st = await start(ctx.h);
    const spy = jest
      .spyOn(prisma, '$transaction')
      .mockRejectedValueOnce(new Error('connection terminated'));
    try {
      const res = await http()
        .post(`${MP}/callback`)
        .set(ctx.h)
        .send({ state: st.state, code: st.code })
        .expect(500);
      expect(res.body.code).toBe('PROVIDER_ERROR');
      expect(JSON.stringify(res.body)).not.toContain('connection terminated');
    } finally {
      spy.mockRestore();
    }
    expect(await row(ctx.biz)).toBeNull();
    await connect(ctx, undefined, 200);
    expect((await row(ctx.biz))!.status).toBe('CONNECTED');
  });

  // ── Desconexión, rotación, límites ─────────────────────────────────────

  it('desconectar: borra los tokens, audita, es idempotente y anula intentos abiertos', async () => {
    const ctx = await biz('disc');
    await connect(ctx, 'SIM-DISC-1', 200);
    const open = await start(ctx.h);
    const res = await http().post(`${MP}/disconnect`).set(ctx.h).expect(200);
    expect(res.body).toMatchObject({ status: 'DISCONNECTED', account: null });
    expect((await row(ctx.biz))!).toMatchObject({
      status: 'DISCONNECTED',
      accessTokenEnc: null,
      refreshTokenEnc: null,
      publicKey: null,
      disconnectedById: ctx.owner,
    });
    await http().post(`${MP}/disconnect`).set(ctx.h).expect(200);
    expect(
      await prisma.auditLog.count({
        where: {
          businessId: ctx.biz,
          action: 'commerce.mercadopago.disconnected',
        },
      }),
    ).toBe(1);
    expect(
      (
        await http()
          .post(`${MP}/callback`)
          .set(ctx.h)
          .send({ state: open.state, code: open.code })
          .expect(409)
      ).body.code,
    ).toBe('STATE_REUSED');
    await expect(accounts.credentialsFor(ctx.biz)).rejects.toMatchObject({
      status: 'DISCONNECTED',
    });
    // Una renovación que estaba en vuelo no revive la conexión.
    expect(await accounts.refresh((await row(ctx.biz))!.id)).toBe(
      'NOT_APPLICABLE',
    );
  });

  it('rotación de la clave de cifrado: re-cifra, audita y la clave vieja ya no hace falta', async () => {
    const ctx = await biz('rot');
    await connect(ctx, 'SIM-ROT-1', 200);
    const tokenBefore = (await accounts.credentialsFor(ctx.biz)).accessToken;
    const rotated: MpConfig = mpConfigFromEnv(
      testEnv({
        COMMERCE_MP_TOKEN_KEYS: `k1:${K1},k2:${K2}`,
        COMMERCE_MP_TOKEN_KEY_ID: 'k2',
      }),
    );
    const svc = new MercadoPagoAccountsService(prisma, audit, rotated, client);
    const admin = await createTestUser(prisma, `${s}-rot-admin`);
    users.push(admin.id);
    // Solo administradores de Flikker pueden dispararla por HTTP.
    await http()
      .post('/platform/commerce/mercadopago/rotate-encryption')
      .set({ 'x-test-user-id': admin.id })
      .expect(403);
    const result = await svc.rotateEncryption(admin.id);
    expect(result.rotated).toBeGreaterThanOrEqual(1);
    const r = (await row(ctx.biz))!;
    expect(r.encKeyId).toBe('k2');
    expect(r.accessTokenEnc).toMatch(/^v1\.k2\./);
    const onlyK2 = CredentialCipher.fromEnv({
      COMMERCE_MP_TOKEN_KEYS: `k2:${K2}`,
      COMMERCE_MP_TOKEN_KEY_ID: 'k2',
    });
    expect(
      onlyK2.decrypt(r.accessTokenEnc!, tokenAad(r.id, 'access', 'TEST')),
    ).toBe(tokenBefore);
    expect(
      await prisma.auditLog.count({
        where: {
          businessId: ctx.biz,
          action: 'commerce.mercadopago.encryption_rotated',
          actorUserId: admin.id,
        },
      }),
    ).toBe(1);
  });

  it('límite de intentos de vinculación por negocio', async () => {
    const ctx = await biz('rate');
    for (let i = 0; i < 5; i++)
      await http().post(`${MP}/connect`).set(ctx.h).expect(200);
    expect(
      (await http().post(`${MP}/connect`).set(ctx.h).expect(429)).body.code,
    ).toBe('TOO_MANY_ATTEMPTS');
  });

  it('sin configuración: la sección se muestra "no disponible" y no se puede iniciar', async () => {
    const ctx = await biz('off');
    const off = new MercadoPagoAccountsService(
      prisma,
      audit,
      mpConfigFromEnv({ NODE_ENV: 'test' }),
      null,
    );
    expect(await off.view(ctx.biz)).toMatchObject({
      available: false,
      unavailableReason: 'DISABLED',
      status: 'NOT_CONNECTED',
    });
    await expect(off.start(ctx.biz, ctx.owner)).rejects.toMatchObject({
      status: 503,
    });
  });

  // ── Ningún secreto en logs ni auditoría ────────────────────────────────

  it('ningún token aparece en logs, auditoría ni estados guardados', async () => {
    const tokens = issued.filter(Boolean);
    expect(tokens.length).toBeGreaterThan(10);
    const audits = await prisma.auditLog.findMany({
      where: { businessId: { in: businesses } },
    });
    const haystack = [...logged, JSON.stringify(audits)].join('\n');
    for (const t of tokens) expect(haystack).not.toContain(t);
    expect(haystack).not.toMatch(/TG-SIM|APP_USR-SIM|TEST-SIM/);
    const states = await prisma.commerceMpOAuthState.findMany({
      where: { businessId: { in: businesses } },
    });
    for (const st of states) expect(st.codeVerifierEnc).toMatch(/^v1\.k1\./);
  });
});
