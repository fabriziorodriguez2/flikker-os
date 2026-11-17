import { createHash, randomBytes } from 'crypto';

/**
 * C4.1 — Cliente OAuth de Mercado Pago (authorization code + PKCE S256).
 *
 * Basado en la documentación oficial (docs/commerce-c4-mercadopago.md §2):
 *  - Autorización: https://auth.mercadopago.com/authorization
 *      ?client_id&response_type=code&platform_id=mp&state&redirect_uri
 *      &code_challenge&code_challenge_method=S256
 *  - Canje y renovación: POST https://api.mercadopago.com/oauth/token
 *      (grant_type authorization_code | refresh_token). El refresh token se
 *      renueva en cada uso; el access token dura 180 días; el code, 10 min.
 *  - Cuenta: GET https://api.mercadopago.com/users/me con el token del vendedor.
 *
 * `LiveMercadoPagoOAuthClient` NO está validado contra una app real de
 * Mercado Pago (no hay credenciales de desarrollo en este entorno). Los
 * tests usan `SimulatedMercadoPagoOAuthClient`.
 *
 * Los errores nunca llevan tokens, cuerpos ni secretos: solo un código.
 */

export interface MpTokenSet {
  accessToken: string;
  refreshToken: string | null;
  publicKey: string | null;
  /** user_id del vendedor que autorizó. */
  userId: string;
  expiresInSec: number;
  scopes: string[];
  liveMode: boolean;
}

export interface MpAccountInfo {
  userId: string;
  nickname: string | null;
  email: string | null;
  siteId: string | null;
}

export type MpOAuthErrorCode =
  /** code vencido/usado o refresh token rechazado: hay que volver a autorizar. */
  | 'INVALID_GRANT'
  /** Token revocado o sin permisos. */
  | 'UNAUTHORIZED'
  /** Caído, timeout, 5xx o 429: reintentar más tarde. */
  | 'PROVIDER_UNAVAILABLE'
  /** Respuesta con forma inesperada. */
  | 'BAD_RESPONSE';

export class MpOAuthError extends Error {
  constructor(readonly code: MpOAuthErrorCode) {
    super(`MP_OAUTH_${code}`);
    this.name = 'MpOAuthError';
  }
}

export interface MercadoPagoOAuthClient {
  readonly mode: 'SIMULATED' | 'LIVE';
  authorizationUrl(input: {
    state: string;
    codeChallenge: string;
    redirectUri: string;
  }): string;
  exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    testToken: boolean;
  }): Promise<MpTokenSet>;
  refresh(refreshToken: string): Promise<MpTokenSet>;
  getAccount(accessToken: string): Promise<MpAccountInfo>;
}

export const MP_OAUTH_CLIENT = Symbol('MP_OAUTH_CLIENT');

const AUTH_URL = 'https://auth.mercadopago.com/authorization';
const API = 'https://api.mercadopago.com';
const TIMEOUT_MS = 10_000;

export class LiveMercadoPagoOAuthClient implements MercadoPagoOAuthClient {
  readonly mode = 'LIVE' as const;

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  authorizationUrl(input: {
    state: string;
    codeChallenge: string;
    redirectUri: string;
  }) {
    const url = new URL(AUTH_URL);
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('platform_id', 'mp');
    url.searchParams.set('state', input.state);
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('code_challenge', input.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    testToken: boolean;
  }) {
    return this.token({
      grant_type: 'authorization_code',
      code: input.code,
      code_verifier: input.codeVerifier,
      redirect_uri: input.redirectUri,
      test_token: input.testToken ? 'true' : 'false',
    });
  }

  refresh(refreshToken: string) {
    return this.token({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
  }

  async getAccount(accessToken: string): Promise<MpAccountInfo> {
    const body = await this.call(`${API}/users/me`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const id = body.id;
    if (typeof id !== 'number' && typeof id !== 'string') {
      throw new MpOAuthError('BAD_RESPONSE');
    }
    return {
      userId: String(id),
      nickname: typeof body.nickname === 'string' ? body.nickname : null,
      email: typeof body.email === 'string' ? body.email : null,
      siteId: typeof body.site_id === 'string' ? body.site_id : null,
    };
  }

  private async token(params: Record<string, string>): Promise<MpTokenSet> {
    const body = await this.call(`${API}/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        ...params,
      }),
    });
    const accessToken = body.access_token;
    const userId = body.user_id;
    if (
      typeof accessToken !== 'string' ||
      (typeof userId !== 'number' && typeof userId !== 'string')
    ) {
      throw new MpOAuthError('BAD_RESPONSE');
    }
    return {
      accessToken,
      refreshToken:
        typeof body.refresh_token === 'string' ? body.refresh_token : null,
      publicKey: typeof body.public_key === 'string' ? body.public_key : null,
      userId: String(userId),
      expiresInSec:
        typeof body.expires_in === 'number' ? body.expires_in : 180 * 86_400,
      scopes:
        typeof body.scope === 'string'
          ? body.scope.split(/[\s,]+/).filter(Boolean)
          : [],
      liveMode: body.live_mode === true,
    };
  }

  private async call(
    url: string,
    init: RequestInit,
  ): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new MpOAuthError('PROVIDER_UNAVAILABLE');
    }
    if (res.status >= 500 || res.status === 429) {
      throw new MpOAuthError('PROVIDER_UNAVAILABLE');
    }
    const json = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (res.status === 401 || res.status === 403)
      throw new MpOAuthError('UNAUTHORIZED');
    if (!res.ok) {
      const err = typeof json?.error === 'string' ? json.error : '';
      throw new MpOAuthError(
        err === 'invalid_grant' || res.status === 400
          ? 'INVALID_GRANT'
          : 'BAD_RESPONSE',
      );
    }
    if (!json || typeof json !== 'object')
      throw new MpOAuthError('BAD_RESPONSE');
    return json;
  }
}

interface SimGrant {
  sellerId: string;
  issuedAt: number;
  codeChallenge?: string;
}
interface SimSeller {
  nickname: string;
  email: string;
  revoked: boolean;
}

/**
 * Proveedor OAuth SIMULADO: códigos de un solo uso (10 min), refresh token
 * que rota en cada uso, revocación, caídas y latencia controlables. Nunca
 * llama a Mercado Pago. Prohibido en producción (ver mp-config.ts).
 */
export class SimulatedMercadoPagoOAuthClient implements MercadoPagoOAuthClient {
  readonly mode = 'SIMULATED' as const;
  private readonly codes = new Map<string, SimGrant>();
  private readonly access = new Map<string, string>();
  private readonly refreshTokens = new Map<string, string>();
  private readonly sellers = new Map<string, SimSeller>();
  private readonly challenges = new Map<string, string>();
  private outages = 0;
  private delayMs = 0;
  private seq = 0;
  /** Cuántas veces se canjeó un refresh token (tests de concurrencia). */
  refreshCalls = 0;
  /** Vida del access token emitido (segundos). */
  accessTtlSec = 180 * 86_400;

  constructor(private readonly now: () => number = Date.now) {}

  authorizationUrl(input: {
    state: string;
    codeChallenge: string;
    redirectUri: string;
  }) {
    // El "consentimiento" simulado vuelve directo al callback con un código
    // nuevo, de un vendedor nuevo (salvo que el test lo fije con authorizeAs).
    const code = this.issueCode(this.nextSeller(), input.codeChallenge);
    const url = new URL(input.redirectUri);
    url.searchParams.set('code', code);
    url.searchParams.set('state', input.state);
    return url.toString();
  }

  // ── Controles para tests ──
  /** Emite un código como si `sellerId` hubiera autorizado. */
  issueCode(sellerId: string, codeChallenge?: string): string {
    this.ensureSeller(sellerId);
    const code = `TG-SIM-${randomBytes(12).toString('hex')}`;
    this.codes.set(code, { sellerId, issuedAt: this.now(), codeChallenge });
    return code;
  }
  /** Fija el challenge esperado para un código (PKCE) emitido antes del start. */
  bindChallenge(code: string, challenge: string) {
    this.challenges.set(code, challenge);
  }
  revoke(sellerId: string) {
    this.ensureSeller(sellerId).revoked = true;
  }
  failNext(n: number) {
    this.outages = n;
  }
  setDelay(ms: number) {
    this.delayMs = ms;
  }

  async exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    testToken: boolean;
  }) {
    await this.gate();
    const grant = this.codes.get(input.code);
    this.codes.delete(input.code);
    if (!grant || this.now() - grant.issuedAt > 10 * 60_000) {
      throw new MpOAuthError('INVALID_GRANT');
    }
    const challenge = this.challenges.get(input.code) ?? grant.codeChallenge;
    if (challenge && challenge !== s256(input.codeVerifier)) {
      throw new MpOAuthError('INVALID_GRANT');
    }
    return this.issueTokens(grant.sellerId, input.testToken);
  }

  async refresh(refreshToken: string) {
    await this.gate();
    this.refreshCalls += 1;
    const sellerId = this.refreshTokens.get(refreshToken);
    // Rota: el refresh token usado deja de valer.
    this.refreshTokens.delete(refreshToken);
    if (!sellerId || this.sellers.get(sellerId)?.revoked) {
      throw new MpOAuthError('INVALID_GRANT');
    }
    return this.issueTokens(sellerId, false);
  }

  async getAccount(accessToken: string): Promise<MpAccountInfo> {
    await this.gate();
    const sellerId = this.access.get(accessToken);
    const seller = sellerId ? this.sellers.get(sellerId) : undefined;
    if (!sellerId || !seller || seller.revoked)
      throw new MpOAuthError('UNAUTHORIZED');
    return {
      userId: sellerId,
      nickname: seller.nickname,
      email: seller.email,
      siteId: 'MLU',
    };
  }

  /** ¿El access token sigue sirviendo? (lo usaría la API de pagos). */
  isAccessValid(accessToken: string) {
    const sellerId = this.access.get(accessToken);
    return Boolean(sellerId && !this.sellers.get(sellerId)?.revoked);
  }

  private issueTokens(sellerId: string, testToken: boolean): MpTokenSet {
    const n = ++this.seq;
    const accessToken = `${testToken ? 'TEST' : 'APP_USR'}-SIM-${randomBytes(16).toString('hex')}-${n}`;
    const refreshToken = `TG-SIM-R-${randomBytes(16).toString('hex')}-${n}`;
    this.access.set(accessToken, sellerId);
    this.refreshTokens.set(refreshToken, sellerId);
    return {
      accessToken,
      refreshToken,
      publicKey: `APP_USR-SIM-PK-${sellerId}`,
      userId: sellerId,
      expiresInSec: this.accessTtlSec,
      scopes: ['offline_access', 'read', 'write'],
      liveMode: !testToken,
    };
  }

  private nextSeller() {
    return `SIM${100000 + this.sellers.size + 1}`;
  }

  private ensureSeller(sellerId: string): SimSeller {
    let s = this.sellers.get(sellerId);
    if (!s) {
      s = {
        nickname: `VENDEDOR_${sellerId}`,
        email: `vendedor.${sellerId.toLowerCase()}@example.test`,
        revoked: false,
      };
      this.sellers.set(sellerId, s);
    }
    return s;
  }

  private async gate() {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.outages > 0) {
      this.outages -= 1;
      throw new MpOAuthError('PROVIDER_UNAVAILABLE');
    }
  }
}

export const s256 = (verifier: string) =>
  createHash('sha256').update(verifier).digest('base64url');
