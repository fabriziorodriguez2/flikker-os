import { createHmac, randomBytes } from 'crypto';
import { Prisma } from '@prisma/client';
import {
  buildCheckoutRequest,
  mapOrdersApiStatus,
  toProviderPaymentState,
  verifyCheckoutState,
  type CheckoutState,
  type OrderForCheckout,
} from './checkout-gateway';
import {
  CredentialCipher,
  CredentialDecryptError,
  CredentialKeyError,
  tokenAad,
} from './credential-cipher';
import { maskEmail } from './mp-accounts.service';
import { isSafeRedirect, mpConfigFromEnv } from './mp-config';
import {
  LiveMercadoPagoOAuthClient,
  MpOAuthError,
  s256,
  SimulatedMercadoPagoOAuthClient,
} from './mp-oauth.client';
import { signatureManifest, verifyMpSignature } from './mp-webhook-signature';

const hex = () => randomBytes(32).toString('hex');

describe('C4.1 — cifrado de credenciales', () => {
  const K1 = hex();
  const K2 = hex();
  const ring = (keys: string, active: string) =>
    CredentialCipher.fromEnv({
      COMMERCE_MP_TOKEN_KEYS: keys,
      COMMERCE_MP_TOKEN_KEY_ID: active,
    });

  it('cifra con AES-256-GCM y AAD: otra fila, campo o entorno no descifra', () => {
    const c = ring(`k1:${K1}`, 'k1');
    const enc = c.encrypt(
      'APP_USR-secreto',
      tokenAad('fila-1', 'access', 'TEST'),
    );
    expect(enc).toMatch(/^v1\.k1\./);
    expect(enc).not.toContain('secreto');
    expect(c.decrypt(enc, tokenAad('fila-1', 'access', 'TEST'))).toBe(
      'APP_USR-secreto',
    );
    for (const aad of [
      tokenAad('fila-2', 'access', 'TEST'),
      tokenAad('fila-1', 'refresh', 'TEST'),
      tokenAad('fila-1', 'access', 'PRODUCTION'),
    ]) {
      expect(() => c.decrypt(enc, aad)).toThrow(CredentialDecryptError);
    }
    // IV aleatorio: el mismo texto da sobres distintos.
    expect(c.encrypt('x', 'a')).not.toBe(c.encrypt('x', 'a'));
  });

  it('detecta alteraciones y no filtra detalles en el error', () => {
    const c = ring(`k1:${K1}`, 'k1');
    const enc = c.encrypt('token', 'aad');
    const parts = enc.split('.');
    const ct = Buffer.from(parts[4], 'base64url');
    ct[0] ^= 1;
    parts[4] = ct.toString('base64url');
    expect(() => c.decrypt(parts.join('.'), 'aad')).toThrow(
      'CREDENTIAL_DECRYPT_FAILED',
    );
    expect(() => c.decrypt('basura', 'aad')).toThrow(CredentialDecryptError);
  });

  it('rotación: descifra con la clave del sobre y cifra con la activa', () => {
    const old = ring(`k1:${K1}`, 'k1');
    const both = ring(`k1:${K1},k2:${K2}`, 'k2');
    const enc = old.encrypt('t', 'a');
    expect(both.needsRotation(enc)).toBe(true);
    expect(both.decrypt(enc, 'a')).toBe('t');
    const re = both.encrypt('t', 'a');
    expect(both.keyIdOf(re)).toBe('k2');
    expect(() => ring(`k2:${K2}`, 'k2').decrypt(enc, 'a')).toThrow(
      CredentialDecryptError,
    );
  });

  it('rechaza configuraciones de claves inválidas, duplicadas o triviales', () => {
    const code = (keys: string | undefined, active: string | undefined) => {
      try {
        CredentialCipher.fromEnv({
          COMMERCE_MP_TOKEN_KEYS: keys,
          COMMERCE_MP_TOKEN_KEY_ID: active,
        });
        return 'OK';
      } catch (e) {
        return (e as CredentialKeyError).code;
      }
    };
    expect(code(undefined, 'k1')).toBe('TOKEN_KEYS_MISSING');
    expect(code(`k1:${K1}`, undefined)).toBe('TOKEN_KEY_ID_MISSING');
    expect(code('k1:abc', 'k1')).toBe('TOKEN_KEYS_INVALID');
    expect(code(`k1:${K1},k1:${K2}`, 'k1')).toBe('TOKEN_KEYS_DUPLICATED');
    expect(code(`k1:${'0'.repeat(64)}`, 'k1')).toBe('TOKEN_KEY_WEAK');
    expect(code(`k1:${'ab'.repeat(32)}`, 'k1')).toBe('TOKEN_KEY_WEAK');
    expect(code(`k1:${K1}`, 'k9')).toBe('TOKEN_KEY_ID_UNKNOWN');
    expect(code(`k1:${K1}`, 'k1')).toBe('OK');
  });
});

describe('C4.1 — configuración', () => {
  const keys = {
    COMMERCE_MP_TOKEN_KEYS: `k1:${hex()}`,
    COMMERCE_MP_TOKEN_KEY_ID: 'k1',
  };

  it('apagado por defecto; simulado nunca en producción; producción requiere habilitación explícita', () => {
    expect(mpConfigFromEnv({})).toMatchObject({
      available: false,
      reason: 'DISABLED',
      environment: 'TEST',
    });
    expect(
      mpConfigFromEnv({
        ...keys,
        COMMERCE_MP_MODE: 'simulated',
        NODE_ENV: 'production',
      }),
    ).toMatchObject({ available: false, reason: 'SIMULATED_IN_PRODUCTION' });
    expect(
      mpConfigFromEnv({
        ...keys,
        COMMERCE_MP_MODE: 'live',
        COMMERCE_MP_ENVIRONMENT: 'production',
      }),
    ).toMatchObject({ available: false, reason: 'PRODUCTION_NOT_ENABLED' });
    expect(
      mpConfigFromEnv({ ...keys, COMMERCE_MP_MODE: 'simulated' }),
    ).toMatchObject({ available: true, mode: 'SIMULATED' });
    expect(mpConfigFromEnv({ COMMERCE_MP_MODE: 'simulated' })).toMatchObject({
      available: false,
      reason: 'TOKEN_KEYS_MISSING',
    });
    expect(
      mpConfigFromEnv({ ...keys, COMMERCE_MP_MODE: 'otro' }),
    ).toMatchObject({ available: false, reason: 'INVALID_MODE' });
  });

  it('live exige client id/secret y un redirect central, estático y https', () => {
    const live = { ...keys, COMMERCE_MP_MODE: 'live', NODE_ENV: 'production' };
    expect(mpConfigFromEnv(live)).toMatchObject({
      available: false,
      reason: 'CLIENT_CREDENTIALS_MISSING',
    });
    const creds = {
      ...live,
      COMMERCE_MP_CLIENT_ID: 'id',
      COMMERCE_MP_CLIENT_SECRET: 'sec',
    };
    expect(mpConfigFromEnv(creds)).toMatchObject({
      available: false,
      reason: 'REDIRECT_URI_INVALID',
    });
    const ok = mpConfigFromEnv({
      ...creds,
      WEB_BASE_URL: 'https://app.flikker.test',
      COMMERCE_MP_REDIRECT_URI:
        'https://app.flikker.test/dashboard/commerce/pagos/mercadopago/callback',
    });
    expect(ok).toMatchObject({
      available: true,
      mode: 'LIVE',
      clientSecret: 'sec',
    });

    const env = {
      NODE_ENV: 'production',
      WEB_BASE_URL: 'https://app.flikker.test',
      COMMERCE_STORE_DOMAIN: 'flikker.test',
    };
    const cb = '/dashboard/commerce/pagos/mercadopago/callback';
    expect(isSafeRedirect(`https://app.flikker.test${cb}`, env)).toBe(true);
    expect(isSafeRedirect(`http://app.flikker.test${cb}`, env)).toBe(false);
    expect(isSafeRedirect(`https://app.flikker.test${cb}?b=1`, env)).toBe(
      false,
    );
    // Una tienda (subdominio del dominio de tiendas) nunca recibe el OAuth,
    // aunque alguien configure su host como si fuera el panel.
    expect(isSafeRedirect(`https://pepe.flikker.test${cb}`, env)).toBe(false);
    expect(
      isSafeRedirect(`https://pepe.flikker.test${cb}`, {
        ...env,
        WEB_BASE_URL: 'https://pepe.flikker.test',
      }),
    ).toBe(false);
    expect(isSafeRedirect('https://app.flikker.test/otra-ruta', env)).toBe(
      false,
    );
    expect(isSafeRedirect(`https://otro.sitio.test${cb}`, env)).toBe(false);
    expect(isSafeRedirect(`http://localhost:3000${cb}`, env)).toBe(false);
    expect(
      isSafeRedirect(`http://localhost:3000${cb}`, { NODE_ENV: 'development' }),
    ).toBe(true);
  });
});

describe('C4.1 — cliente OAuth real (contra un fetch falso; NO valida Mercado Pago)', () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const reply = (status: number, body: unknown) => () =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  const make = (impl: () => Promise<Response>) =>
    new LiveMercadoPagoOAuthClient('CLIENTE', 'SECRETO-APP', ((
      url: string,
      init: RequestInit,
    ) => {
      calls.push({ url, init });
      return impl();
    }) as unknown as typeof fetch);

  it('URL de autorización con state, PKCE S256 y redirect exacto', () => {
    const url = new URL(
      make(reply(200, {})).authorizationUrl({
        state: 'st',
        codeChallenge: 'ch',
        redirectUri: 'https://app.test/mercadopago/callback',
      }),
    );
    expect(url.origin + url.pathname).toBe(
      'https://auth.mercadopago.com/authorization',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'CLIENTE',
      response_type: 'code',
      platform_id: 'mp',
      state: 'st',
      redirect_uri: 'https://app.test/mercadopago/callback',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
    });
  });

  it('canje: body con code_verifier y test_token, secreto solo en el body y nunca en errores', async () => {
    const c = make(
      reply(200, {
        access_token: 'APP_USR-1',
        refresh_token: 'TG-1',
        public_key: 'APP_USR-pk',
        user_id: 123,
        expires_in: 15552000,
        scope: 'offline_access read write',
        live_mode: true,
      }),
    );
    const t = await c.exchangeCode({
      code: 'TG-code',
      codeVerifier: 'v'.repeat(64),
      redirectUri: 'https://app.test/mercadopago/callback',
      testToken: false,
    });
    expect(t).toMatchObject({
      userId: '123',
      scopes: ['offline_access', 'read', 'write'],
      liveMode: true,
      expiresInSec: 15552000,
    });
    const last = calls.at(-1)!;
    expect(last.url).toBe('https://api.mercadopago.com/oauth/token');
    expect(JSON.parse(last.init.body as string)).toMatchObject({
      grant_type: 'authorization_code',
      client_secret: 'SECRETO-APP',
      code_verifier: 'v'.repeat(64),
      test_token: 'false',
    });

    const cases: [number, unknown, string][] = [
      [
        400,
        { error: 'invalid_grant', message: 'TG-code SECRETO-APP' },
        'INVALID_GRANT',
      ],
      [401, { message: 'invalid_token' }, 'UNAUTHORIZED'],
      [503, {}, 'PROVIDER_UNAVAILABLE'],
      [429, {}, 'PROVIDER_UNAVAILABLE'],
      [200, { nada: true }, 'BAD_RESPONSE'],
    ];
    for (const [status, body, code] of cases) {
      const err = (await make(reply(status, body))
        .refresh('TG-viejo')
        .catch((e: unknown) => e)) as MpOAuthError;
      expect(err).toBeInstanceOf(MpOAuthError);
      expect(err.code).toBe(code);
      expect(`${err.message} ${err.stack}`).not.toMatch(
        /SECRETO|TG-viejo|TG-code/,
      );
    }
    const net = (await make(() => Promise.reject(new Error('ECONNRESET TG-x')))
      .refresh('TG-x')
      .catch((e: unknown) => e)) as MpOAuthError;
    expect(net.code).toBe('PROVIDER_UNAVAILABLE');
  });

  it('cuenta: GET /users/me con Bearer', async () => {
    const acc = await make(
      reply(200, {
        id: 99,
        nickname: 'TIENDA',
        email: 'a@b.uy',
        site_id: 'MLU',
      }),
    ).getAccount('APP_USR-x');
    expect(acc).toEqual({
      userId: '99',
      nickname: 'TIENDA',
      email: 'a@b.uy',
      siteId: 'MLU',
    });
    expect(calls.at(-1)!.url).toBe('https://api.mercadopago.com/users/me');
    expect(
      (calls.at(-1)!.init.headers as Record<string, string>).Authorization,
    ).toBe('Bearer APP_USR-x');
  });
});

describe('C4.1 — proveedor OAuth simulado', () => {
  it('código de un solo uso, vence a los 10 min, refresh token rota', async () => {
    let now = Date.now();
    const sim = new SimulatedMercadoPagoOAuthClient(() => now);
    const code = sim.issueCode('S1');
    const t = await sim.exchangeCode({
      code,
      codeVerifier: 'v',
      redirectUri: 'r',
      testToken: false,
    });
    await expect(
      sim.exchangeCode({
        code,
        codeVerifier: 'v',
        redirectUri: 'r',
        testToken: false,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_GRANT' });
    const t2 = await sim.refresh(t.refreshToken!);
    await expect(sim.refresh(t.refreshToken!)).rejects.toMatchObject({
      code: 'INVALID_GRANT',
    });
    expect(t2.userId).toBe('S1');
    const late = sim.issueCode('S1');
    now += 11 * 60_000;
    await expect(
      sim.exchangeCode({
        code: late,
        codeVerifier: 'v',
        redirectUri: 'r',
        testToken: false,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_GRANT' });
  });

  it('PKCE: el challenge de la URL se exige en el canje', async () => {
    const sim = new SimulatedMercadoPagoOAuthClient();
    const verifier = 'x'.repeat(64);
    const url = new URL(
      sim.authorizationUrl({
        state: 's',
        codeChallenge: s256(verifier),
        redirectUri: 'http://localhost/cb',
      }),
    );
    const code = url.searchParams.get('code')!;
    await expect(
      sim.exchangeCode({
        code,
        codeVerifier: 'otro'.repeat(16),
        redirectUri: 'r',
        testToken: false,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_GRANT' });
    const ok = sim.issueCode('S2', s256(verifier));
    await expect(
      sim.exchangeCode({
        code: ok,
        codeVerifier: verifier,
        redirectUri: 'r',
        testToken: false,
      }),
    ).resolves.toMatchObject({ userId: 'S2' });
  });
});

describe('C4.0 — firma de avisos de Mercado Pago (contrato de C4.3)', () => {
  const secret = 'clave-webhooks-de-prueba';
  const sign = (manifest: string) =>
    createHmac('sha256', secret).update(manifest).digest('hex');
  const now = 1_742_505_638_000;

  it('manifest oficial: id en minúsculas si es alfanumérico, pares vacíos omitidos', () => {
    expect(
      signatureManifest({
        dataId: 'ORD01ABC',
        requestId: 'req-1',
        ts: '1742505638',
      }),
    ).toBe('id:ord01abc;request-id:req-1;ts:1742505638;');
    expect(
      signatureManifest({ dataId: null, requestId: 'req-1', ts: '1' }),
    ).toBe('request-id:req-1;ts:1;');
    expect(signatureManifest({ dataId: '123', requestId: null, ts: '1' })).toBe(
      'id:123;ts:1;',
    );
  });

  it('acepta una firma válida (ts en segundos o milisegundos) y rechaza el resto', () => {
    const ts = String(now / 1000);
    const v1 = sign(`id:ord01abc;request-id:req-1;ts:${ts};`);
    const base = { xRequestId: 'req-1', dataId: 'ORD01ABC', secret, now };
    expect(
      verifyMpSignature({ ...base, xSignature: `ts=${ts},v1=${v1}` }),
    ).toEqual({ ok: true, ts: now });
    const tsMs = String(now);
    expect(
      verifyMpSignature({
        ...base,
        xSignature: `ts=${tsMs},v1=${sign(`id:ord01abc;request-id:req-1;ts:${tsMs};`)}`,
      }).ok,
    ).toBe(true);

    expect(
      verifyMpSignature({
        ...base,
        xSignature: `ts=${ts},v1=${v1}`,
        dataId: 'ORD02',
      }),
    ).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    expect(
      verifyMpSignature({
        ...base,
        xSignature: `ts=${ts},v1=${v1}`,
        xRequestId: 'req-2',
      }),
    ).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    expect(
      verifyMpSignature({
        ...base,
        xSignature: `ts=${ts},v1=${v1}`,
        now: now + 10 * 60_000,
      }),
    ).toEqual({ ok: false, reason: 'STALE' });
    expect(
      verifyMpSignature({
        ...base,
        xSignature: `ts=${ts},v1=${v1}`,
        secret: 'otra',
      }),
    ).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    expect(
      verifyMpSignature({
        ...base,
        xSignature: `ts=${ts},v1=${v1}`,
        secret: '',
      }),
    ).toEqual({ ok: false, reason: 'NO_SECRET' });
    expect(verifyMpSignature({ ...base, xSignature: undefined })).toEqual({
      ok: false,
      reason: 'MISSING_HEADER',
    });
    expect(verifyMpSignature({ ...base, xSignature: 'ts=abc,v1=zz' })).toEqual({
      ok: false,
      reason: 'MALFORMED',
    });
  });
});

describe('C4.0 — contrato de cobro (sin cobros reales)', () => {
  const now = new Date('2026-11-17T15:00:00Z');
  const order = (patch: Partial<OrderForCheckout> = {}): OrderForCheckout => ({
    id: 'ord-1',
    status: 'PENDING_PAYMENT',
    paymentMethod: 'MERCADO_PAGO',
    total: new Prisma.Decimal('480.00'),
    currency: 'UYU',
    expiresAt: new Date(now.getTime() + 15 * 60_000),
    test: false,
    items: [
      {
        productName: 'Medialuna',
        quantity: 4,
        lineTotal: new Prisma.Decimal('200.00'),
      },
      {
        productName: 'Café',
        quantity: 2,
        lineTotal: new Prisma.Decimal('200.00'),
      },
    ],
    ...patch,
  });
  const opts = {
    attempt: 1,
    now,
    backUrlBase: 'https://pepe.tiendas.test/pedido/abc',
    notificationUrl: null,
    payerEmail: null,
  };

  it('el monto sale del pedido; si las líneas no suman el total (envío), una sola línea con el total', () => {
    const r = buildCheckoutRequest(order(), opts);
    expect(r.ok && r.request).toMatchObject({
      amount: '480.00',
      currency: 'UYU',
      externalReference: 'ord-1',
      idempotencyKey: 'mp:ord-1:1',
      items: [{ title: 'Pedido', quantity: 1, unitPrice: '480.00' }],
    });
    const exact = buildCheckoutRequest(
      order({ total: new Prisma.Decimal('400.00') }),
      opts,
    );
    expect(exact.ok && exact.request.items.map((i) => i.title)).toEqual([
      'Medialuna ×4',
      'Café ×2',
    ]);
  });

  it('no se cobra un pedido vencido, cancelado, pagado, de prueba o en efectivo', () => {
    const reason = (o: OrderForCheckout) => {
      const r = buildCheckoutRequest(o, opts);
      return r.ok ? 'OK' : r.reason;
    };
    expect(reason(order({ status: 'CANCELLED' }))).toBe(
      'ORDER_NOT_AWAITING_PAYMENT',
    );
    expect(reason(order({ status: 'PENDING_ACCEPTANCE' }))).toBe(
      'ORDER_NOT_AWAITING_PAYMENT',
    );
    expect(reason(order({ expiresAt: new Date(now.getTime() - 1) }))).toBe(
      'ORDER_EXPIRED',
    );
    expect(reason(order({ expiresAt: null }))).toBe('ORDER_EXPIRED');
    expect(reason(order({ test: true }))).toBe('TEST_ORDER');
    expect(reason(order({ paymentMethod: 'CASH_ON_PICKUP' }))).toBe(
      'NOT_MERCADO_PAGO',
    );
  });

  const state = (patch: Partial<CheckoutState> = {}): CheckoutState => ({
    checkoutId: 'ORD01',
    status: 'APPROVED',
    statusDetail: 'accredited',
    amount: '480.00',
    paidAmount: '480.00',
    refundedAmount: '0.00',
    currency: 'UYU',
    sellerUserId: '123',
    externalReference: 'ord-1',
    liveMode: false,
    paymentIds: ['PAY01'],
    ...patch,
  });
  const expected = {
    orderId: 'ord-1',
    amount: '480.00',
    currency: 'UYU',
    account: { mpUserId: '123', environment: 'TEST' as const },
  };

  it('verifica pedido, vendedor, entorno, moneda y monto antes de tocar el pedido', () => {
    expect(verifyCheckoutState(state(), expected)).toEqual([]);
    expect(
      verifyCheckoutState(state({ externalReference: 'ord-2' }), expected),
    ).toEqual(['REFERENCE_MISMATCH']);
    expect(
      verifyCheckoutState(state({ sellerUserId: '999' }), expected),
    ).toEqual(['SELLER_MISMATCH']);
    expect(verifyCheckoutState(state({ liveMode: true }), expected)).toEqual([
      'ENVIRONMENT_MISMATCH',
    ]);
    expect(verifyCheckoutState(state({ currency: 'USD' }), expected)).toEqual([
      'CURRENCY_MISMATCH',
    ]);
    expect(
      verifyCheckoutState(state({ paidAmount: '1.00' }), expected),
    ).toEqual(['AMOUNT_MISMATCH']);
  });

  it('compatible con el conciliador de C3.5: solo "aprobado" avanza; devoluciones y contracargos no', () => {
    expect(toProviderPaymentState(state())).toEqual({
      status: 'APPROVED',
      amount: '480.00',
      currency: 'UYU',
      externalReference: 'ord-1',
    });
    expect(toProviderPaymentState(state({ status: 'PROCESSING' })).status).toBe(
      'IN_PROCESS',
    );
    expect(toProviderPaymentState(state({ status: 'CANCELED' })).status).toBe(
      'REJECTED',
    );
    for (const s of [
      'REFUNDED',
      'PARTIALLY_REFUNDED',
      'CHARGED_BACK',
      'UNKNOWN',
    ] as const) {
      expect(toProviderPaymentState(state({ status: s })).status).toBe(
        'UNKNOWN',
      );
    }
  });

  it('estados de Orders API (tabla oficial) → estado normalizado', () => {
    expect(mapOrdersApiStatus('processed', 'accredited')).toBe('APPROVED');
    expect(mapOrdersApiStatus('processed', 'partially_refunded')).toBe(
      'PARTIALLY_REFUNDED',
    );
    expect(mapOrdersApiStatus('refunded', 'refunded')).toBe('REFUNDED');
    expect(mapOrdersApiStatus('action_required', 'waiting_capture')).toBe(
      'ACTION_REQUIRED',
    );
    expect(mapOrdersApiStatus('failed', 'high_risk')).toBe('FAILED');
    expect(mapOrdersApiStatus('canceled', 'canceled')).toBe('CANCELED');
    expect(mapOrdersApiStatus('processed', 'otra-cosa')).toBe('UNKNOWN');
    expect(mapOrdersApiStatus('nuevo', null)).toBe('UNKNOWN');
  });
});

describe('C4.1 — datos visibles de la cuenta', () => {
  it('email enmascarado', () => {
    expect(maskEmail('tienda.pepe@gmail.com')).toBe('t••••••@gmail.com');
    expect(maskEmail('ab@x.uy')).toBe('a••@x.uy');
    expect(maskEmail(null)).toBeNull();
    expect(maskEmail('sin-arroba')).toBeNull();
  });
});
