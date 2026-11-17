import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Prisma, type CommerceMpConnection } from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { AuditService } from '../../../common/services/audit.service';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  CredentialDecryptError,
  tokenAad,
  verifierAad,
} from './credential-cipher';
import { MP_CONFIG, type MpConfig, type MpEnv } from './mp-config';
import {
  MP_OAUTH_CLIENT,
  MpOAuthError,
  s256,
  type MercadoPagoOAuthClient,
  type MpTokenSet,
} from './mp-oauth.client';

/**
 * C4.1 — Cuentas de Mercado Pago de cada comercio (docs/commerce-c4-mercadopago.md §4–§6).
 *
 * Reglas:
 *  - OAuth oficial (authorization code + PKCE S256). El comercio nunca copia
 *    tokens ni secretos en un formulario.
 *  - `state` de un solo uso, 10 minutos, atado a usuario + negocio + entorno.
 *    Se guarda su hash; el code_verifier va cifrado y nunca sale del backend.
 *  - La cuenta conectada es la que dice Mercado Pago (users/me con el token
 *    recibido), no la que diga el navegador. Debe coincidir con el user_id
 *    del token.
 *  - Una cuenta de MP no puede estar activa en dos negocios (índice parcial).
 *    Un negocio con una cuenta vinculada no la cambia por otra sin desconectar
 *    antes (evita sustitución silenciosa de la cuenta que cobra).
 *  - Tokens solo cifrados (AAD = fila + campo + entorno). Nunca en logs,
 *    auditoría, respuestas ni errores.
 *  - Renovación entre instancias con lease en la fila + escritura condicional
 *    por `credential_version` (el refresh token rota en cada uso).
 *  - Nada de esto habilita cobrar: `checkoutEnabled` sigue en false hasta C4.5.
 */

export const STATE_TTL_MS = 10 * 60_000;
/** Renovar cuando falte menos que esto para vencer (el token dura 180 días). */
export const REFRESH_BEFORE_MS = 30 * 86_400_000;
const LEASE_MS = 60_000;
const STARTS_PER_WINDOW = 5;

export type MpAccountStatus =
  | 'NOT_CONNECTED'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'EXPIRED'
  | 'REAUTH_REQUIRED'
  | 'DISCONNECTED';

export interface MpAccountView {
  available: boolean;
  unavailableReason: string | null;
  mode: 'SIMULATED' | 'LIVE' | null;
  environment: MpEnv;
  status: MpAccountStatus;
  account: {
    mpUserId: string;
    nickname: string | null;
    emailMasked: string | null;
    siteId: string | null;
  } | null;
  connectedAt: string | null;
  expiresAt: string | null;
  lastError: { code: string; at: string } | null;
  /** Siempre false en C4.1: el cobro con Mercado Pago no está habilitado. */
  checkoutEnabled: false;
  /** OAuth real validado contra Mercado Pago (false con el simulado). */
  oauthVerified: boolean;
}

export type CallbackResult =
  | 'CONNECTED'
  | 'RECONNECTED'
  | 'DENIED'
  | 'STATE_INVALID'
  | 'STATE_EXPIRED'
  | 'STATE_REUSED'
  | 'ACCOUNT_LINKED_ELSEWHERE'
  | 'ACCOUNT_DIFFERENT'
  | 'ACCOUNT_MISMATCH'
  | 'ENVIRONMENT_MISMATCH'
  | 'PROVIDER_ERROR'
  | 'PROVIDER_UNAVAILABLE';

/** Error para el panel: código estable + mensaje en castellano, sin datos sensibles. */
export class MpAccountError extends HttpException {
  constructor(
    code: CallbackResult | 'UNAVAILABLE' | 'TOO_MANY_ATTEMPTS',
    status: HttpStatus,
    message: string,
  ) {
    super({ statusCode: status, code, message }, status);
  }
}

const MESSAGES: Record<string, string> = {
  STATE_INVALID:
    'Este enlace de vinculación no es válido para tu sesión. Empezá de nuevo desde Pagos.',
  STATE_EXPIRED:
    'La vinculación tardó demasiado y venció. Empezá de nuevo desde Pagos.',
  STATE_REUSED:
    'Esta vinculación ya se usó. Si no quedó conectada, empezá de nuevo desde Pagos.',
  ACCOUNT_LINKED_ELSEWHERE:
    'Esa cuenta de Mercado Pago ya está vinculada a otro negocio de Flikker. Desvinculala allí primero.',
  ACCOUNT_DIFFERENT:
    'Tu negocio ya tiene otra cuenta de Mercado Pago vinculada. Desconectala antes de vincular una distinta.',
  ACCOUNT_MISMATCH:
    'Mercado Pago devolvió datos de cuenta que no coinciden. No vinculamos nada; probá de nuevo.',
  ENVIRONMENT_MISMATCH:
    'La cuenta autorizada es de otro entorno (pruebas o producción). No vinculamos nada.',
  PROVIDER_ERROR:
    'Mercado Pago rechazó la autorización. Empezá de nuevo desde Pagos.',
  PROVIDER_UNAVAILABLE:
    'Mercado Pago no respondió. Probá de nuevo en unos minutos.',
};

export class MpAccountUnavailableError extends Error {
  constructor(readonly status: MpAccountStatus) {
    super(`MP_ACCOUNT_${status}`);
    this.name = 'MpAccountUnavailableError';
  }
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

export function maskEmail(email: string | null): string | null {
  if (!email || !email.includes('@')) return null;
  const [user, domain] = email.split('@');
  return `${user.slice(0, 1)}${'•'.repeat(Math.max(2, Math.min(6, user.length - 1)))}@${domain}`;
}

@Injectable()
export class MercadoPagoAccountsService {
  private readonly logger = new Logger(MercadoPagoAccountsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(MP_CONFIG) private readonly config: MpConfig,
    @Inject(MP_OAUTH_CLIENT)
    private readonly client: MercadoPagoOAuthClient | null,
  ) {
    if (!config.available) {
      this.logger.log(
        `Vinculación con Mercado Pago no disponible (${config.reason}).`,
      );
    }
  }

  private get env(): MpEnv {
    return this.config.environment;
  }

  private ready(): {
    client: MercadoPagoOAuthClient;
    config: MpConfig & {
      cipher: NonNullable<MpConfig['cipher']>;
      redirectUri: string;
    };
  } {
    if (
      !this.config.available ||
      !this.client ||
      !this.config.cipher ||
      !this.config.redirectUri
    ) {
      throw new MpAccountError(
        'UNAVAILABLE',
        HttpStatus.SERVICE_UNAVAILABLE,
        'La vinculación con Mercado Pago todavía no está disponible.',
      );
    }
    return { client: this.client, config: this.config as never };
  }

  // ── Vista para el panel ──────────────────────────────────────────────

  async view(businessId: string, now = new Date()): Promise<MpAccountView> {
    const conn = await this.prisma.commerceMpConnection.findUnique({
      where: { businessId_environment: { businessId, environment: this.env } },
    });
    let status: MpAccountStatus = conn ? conn.status : 'NOT_CONNECTED';
    if (!conn || conn.status === 'DISCONNECTED') {
      const pending = await this.prisma.commerceMpOAuthState.count({
        where: {
          businessId,
          environment: this.env,
          consumedAt: null,
          expiresAt: { gt: now },
        },
      });
      if (pending) status = 'CONNECTING';
    }
    if (
      status === 'CONNECTED' &&
      conn?.accessTokenExpiresAt &&
      conn.accessTokenExpiresAt <= now
    ) {
      status = 'EXPIRED';
    }
    const showAccount = conn && conn.status !== 'DISCONNECTED' && conn.mpUserId;
    return {
      available: this.config.available,
      unavailableReason: this.config.available ? null : this.config.reason,
      mode: this.config.mode,
      environment: this.env,
      status,
      account: showAccount
        ? {
            mpUserId: conn.mpUserId!,
            nickname: conn.nickname,
            emailMasked: conn.emailMasked,
            siteId: conn.siteId,
          }
        : null,
      connectedAt: showAccount
        ? (conn.connectedAt?.toISOString() ?? null)
        : null,
      expiresAt: showAccount
        ? (conn.accessTokenExpiresAt?.toISOString() ?? null)
        : null,
      lastError:
        conn?.lastErrorCode && conn.lastErrorAt
          ? { code: conn.lastErrorCode, at: conn.lastErrorAt.toISOString() }
          : null,
      checkoutEnabled: false,
      oauthVerified: false,
    };
  }

  // ── Inicio de la autorización ────────────────────────────────────────

  async start(businessId: string, userId: string, now = new Date()) {
    const { client, config } = this.ready();
    const recent = await this.prisma.commerceMpOAuthState.count({
      where: {
        businessId,
        createdAt: { gt: new Date(now.getTime() - STATE_TTL_MS) },
      },
    });
    if (recent >= STARTS_PER_WINDOW) {
      throw new MpAccountError(
        'TOO_MANY_ATTEMPTS',
        HttpStatus.TOO_MANY_REQUESTS,
        'Demasiados intentos de vinculación. Esperá unos minutos.',
      );
    }
    const state = randomBytes(32).toString('base64url');
    const stateHash = sha256(state);
    const verifier = randomBytes(48).toString('base64url'); // 64 caracteres (43–128)
    await this.prisma.commerceMpOAuthState.create({
      data: {
        stateHash,
        businessId,
        userId,
        environment: this.env,
        codeVerifierEnc: config.cipher.encrypt(
          verifier,
          verifierAad(stateHash),
        ),
        expiresAt: new Date(now.getTime() + STATE_TTL_MS),
      },
    });
    await this.audit.log({
      action: 'commerce.mercadopago.connect_started',
      entityType: 'commerce_mp_connection',
      entityId: businessId,
      userId,
      businessId,
      metadata: { environment: this.env, mode: config.mode },
    });
    return {
      authorizationUrl: client.authorizationUrl({
        state,
        codeChallenge: s256(verifier),
        redirectUri: config.redirectUri,
      }),
    };
  }

  // ── Vuelta del OAuth ─────────────────────────────────────────────────

  async complete(
    businessId: string,
    userId: string,
    input: { state: string; code?: string; error?: string },
    now = new Date(),
  ): Promise<{ result: CallbackResult; view: MpAccountView }> {
    const { client, config } = this.ready();
    const stateHash = sha256(input.state ?? '');

    // Consumo atómico: solo el MISMO usuario, en el MISMO negocio y entorno,
    // dentro del plazo y una sola vez. Dos callbacks simultáneos: gana uno.
    const consumed = await this.prisma.commerceMpOAuthState.updateMany({
      where: {
        stateHash,
        businessId,
        userId,
        environment: this.env,
        consumedAt: null,
        expiresAt: { gt: now },
      },
      data: { consumedAt: now },
    });
    if (consumed.count !== 1) {
      const found = await this.prisma.commerceMpOAuthState.findUnique({
        where: { stateHash },
      });
      const code: CallbackResult =
        !found ||
        found.businessId !== businessId ||
        found.userId !== userId ||
        found.environment !== this.env
          ? 'STATE_INVALID'
          : found.consumedAt
            ? 'STATE_REUSED'
            : 'STATE_EXPIRED';
      await this.audit.log({
        action: 'commerce.mercadopago.callback_rejected',
        entityType: 'commerce_mp_connection',
        entityId: businessId,
        userId,
        businessId,
        metadata: { reason: code },
      });
      throw new MpAccountError(
        code,
        code === 'STATE_INVALID' ? HttpStatus.FORBIDDEN : HttpStatus.CONFLICT,
        MESSAGES[code],
      );
    }
    const stateRow = await this.prisma.commerceMpOAuthState.findUniqueOrThrow({
      where: { stateHash },
    });
    const finish = async (result: CallbackResult) => {
      await this.prisma.commerceMpOAuthState.update({
        where: { id: stateRow.id },
        data: { result },
      });
    };

    if (input.error || !input.code) {
      await finish('DENIED');
      await this.audit.log({
        action: 'commerce.mercadopago.connect_denied',
        entityType: 'commerce_mp_connection',
        entityId: businessId,
        userId,
        businessId,
        metadata: { environment: this.env },
      });
      return { result: 'DENIED', view: await this.view(businessId, now) };
    }

    const fail = async (code: CallbackResult, status: HttpStatus) => {
      await finish(code);
      await this.audit.log({
        action: 'commerce.mercadopago.connect_failed',
        entityType: 'commerce_mp_connection',
        entityId: businessId,
        userId,
        businessId,
        metadata: { reason: code, environment: this.env },
      });
      return new MpAccountError(code, status, MESSAGES[code]);
    };

    let tokens: MpTokenSet;
    let account: Awaited<ReturnType<MercadoPagoOAuthClient['getAccount']>>;
    try {
      const verifier = config.cipher.decrypt(
        stateRow.codeVerifierEnc,
        verifierAad(stateHash),
      );
      tokens = await client.exchangeCode({
        code: input.code,
        codeVerifier: verifier,
        redirectUri: config.redirectUri,
        testToken: config.testToken,
      });
      account = await client.getAccount(tokens.accessToken);
    } catch (error) {
      if (
        error instanceof MpOAuthError &&
        error.code === 'PROVIDER_UNAVAILABLE'
      ) {
        throw await fail('PROVIDER_UNAVAILABLE', HttpStatus.BAD_GATEWAY);
      }
      if (
        error instanceof MpOAuthError ||
        error instanceof CredentialDecryptError
      ) {
        throw await fail('PROVIDER_ERROR', HttpStatus.BAD_GATEWAY);
      }
      throw error;
    }

    // La cuenta la decide Mercado Pago, no el navegador.
    if (account.userId !== tokens.userId) {
      throw await fail('ACCOUNT_MISMATCH', HttpStatus.BAD_GATEWAY);
    }
    if (
      this.env === 'PRODUCTION' &&
      (!tokens.liveMode || tokens.accessToken.startsWith('TEST-'))
    ) {
      throw await fail('ENVIRONMENT_MISMATCH', HttpStatus.CONFLICT);
    }

    let result: CallbackResult;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        // Serializa vinculaciones del mismo negocio y entorno.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`mp-conn:${businessId}:${this.env}`}))`;
        const existing = await tx.commerceMpConnection.findUnique({
          where: {
            businessId_environment: { businessId, environment: this.env },
          },
        });
        if (
          existing &&
          existing.status !== 'DISCONNECTED' &&
          existing.mpUserId &&
          existing.mpUserId !== tokens.userId
        ) {
          return 'ACCOUNT_DIFFERENT' as const;
        }
        const id = existing?.id ?? randomUUID();
        const data = {
          status: 'CONNECTED' as const,
          mpUserId: tokens.userId,
          nickname: account.nickname,
          siteId: account.siteId,
          emailMasked: maskEmail(account.email),
          liveMode: tokens.liveMode,
          scopes: tokens.scopes,
          publicKey: tokens.publicKey,
          accessTokenEnc: config.cipher.encrypt(
            tokens.accessToken,
            tokenAad(id, 'access', this.env),
          ),
          refreshTokenEnc: tokens.refreshToken
            ? config.cipher.encrypt(
                tokens.refreshToken,
                tokenAad(id, 'refresh', this.env),
              )
            : null,
          encKeyId: config.cipher.activeKeyId,
          accessTokenExpiresAt: new Date(
            now.getTime() + tokens.expiresInSec * 1000,
          ),
          lastRefreshedAt: now,
          refreshLeaseUntil: null,
          refreshFailures: 0,
          capabilities: {
            oauth: config.mode === 'LIVE' ? 'LIVE_UNVERIFIED' : 'SIMULATED',
            offlineAccess: tokens.scopes.includes('offline_access'),
            ordersApi: 'UNVERIFIED',
            preferencesApi: 'UNVERIFIED',
            refunds: 'UNVERIFIED',
          },
          lastErrorCode: null,
          lastErrorAt: null,
          connectedAt: now,
          connectedById: userId,
          disconnectedAt: null,
          disconnectedById: null,
        };
        if (existing) {
          await tx.commerceMpConnection.update({
            where: { id },
            data: { ...data, credentialVersion: { increment: 1 } },
          });
        } else {
          await tx.commerceMpConnection.create({
            data: { id, businessId, environment: this.env, ...data },
          });
        }
        return existing && existing.status !== 'DISCONNECTED'
          ? ('RECONNECTED' as const)
          : ('CONNECTED' as const);
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw await fail('ACCOUNT_LINKED_ELSEWHERE', HttpStatus.CONFLICT);
      }
      await finish('PROVIDER_ERROR').catch(() => undefined);
      this.logger.error(
        `No se pudo guardar la vinculación de Mercado Pago (negocio ${businessId}).`,
      );
      throw new MpAccountError(
        'PROVIDER_ERROR',
        HttpStatus.INTERNAL_SERVER_ERROR,
        'No pudimos guardar la vinculación. No quedó nada a medias; probá de nuevo.',
      );
    }
    if (result === 'ACCOUNT_DIFFERENT') {
      throw await fail('ACCOUNT_DIFFERENT', HttpStatus.CONFLICT);
    }
    await finish(result);
    await this.audit.log({
      action:
        result === 'RECONNECTED'
          ? 'commerce.mercadopago.reconnected'
          : 'commerce.mercadopago.connected',
      entityType: 'commerce_mp_connection',
      entityId: businessId,
      userId,
      businessId,
      metadata: {
        environment: this.env,
        mpUserId: tokens.userId,
        mode: config.mode,
        liveMode: tokens.liveMode,
      },
    });
    return { result, view: await this.view(businessId, now) };
  }

  // ── Desconexión ──────────────────────────────────────────────────────

  /**
   * Borra los tokens de Flikker (idempotente). La autorización en Mercado Pago
   * la revoca el comercio desde su cuenta: no hay endpoint de revocación
   * documentado que podamos verificar (docs §5.4).
   */
  async disconnect(businessId: string, userId: string, now = new Date()) {
    const conn = await this.prisma.commerceMpConnection.findUnique({
      where: { businessId_environment: { businessId, environment: this.env } },
    });
    if (conn && conn.status !== 'DISCONNECTED') {
      await this.prisma.commerceMpConnection.update({
        where: { id: conn.id },
        data: {
          ...WIPE,
          status: 'DISCONNECTED',
          disconnectedAt: now,
          disconnectedById: userId,
          credentialVersion: { increment: 1 },
        },
      });
      await this.audit.log({
        action: 'commerce.mercadopago.disconnected',
        entityType: 'commerce_mp_connection',
        entityId: businessId,
        userId,
        businessId,
        metadata: { environment: this.env, mpUserId: conn.mpUserId },
      });
    }
    // Un intento de vinculación abierto también se invalida.
    await this.prisma.commerceMpOAuthState.updateMany({
      where: { businessId, consumedAt: null },
      data: { consumedAt: now, result: 'CANCELLED' },
    });
    return this.view(businessId, now);
  }

  // ── Credenciales para C4.2 (solo backend) ───────────────────────────

  /**
   * Access token vigente del comercio, renovándolo si hace falta. Uso interno
   * del motor de pagos (C4.2+): nunca se devuelve por HTTP.
   */
  async credentialsFor(businessId: string, now = new Date()) {
    const { config } = this.ready();
    let conn = await this.prisma.commerceMpConnection.findUnique({
      where: { businessId_environment: { businessId, environment: this.env } },
    });
    if (!conn) throw new MpAccountUnavailableError('NOT_CONNECTED');
    if (
      conn.status === 'CONNECTED' &&
      conn.accessTokenExpiresAt &&
      conn.accessTokenExpiresAt.getTime() - now.getTime() < 86_400_000
    ) {
      await this.refresh(conn.id, now);
      conn = await this.prisma.commerceMpConnection.findUniqueOrThrow({
        where: { id: conn.id },
      });
    }
    if (conn.status !== 'CONNECTED' || !conn.accessTokenEnc || !conn.mpUserId) {
      throw new MpAccountUnavailableError(conn.status);
    }
    if (conn.accessTokenExpiresAt && conn.accessTokenExpiresAt <= now) {
      throw new MpAccountUnavailableError('EXPIRED');
    }
    return {
      connectionId: conn.id,
      mpUserId: conn.mpUserId,
      environment: conn.environment,
      accessToken: config.cipher.decrypt(
        conn.accessTokenEnc,
        tokenAad(conn.id, 'access', conn.environment),
      ),
    };
  }

  /**
   * Renueva credenciales con lease entre instancias. Devuelve qué pasó;
   * nunca tira por errores del proveedor (los deja registrados en la fila).
   */
  async refresh(
    connectionId: string,
    now = new Date(),
  ): Promise<
    | 'REFRESHED'
    | 'IN_PROGRESS'
    | 'REAUTH_REQUIRED'
    | 'RETRY_LATER'
    | 'NOT_APPLICABLE'
  > {
    const { client, config } = this.ready();
    const claimed = await this.prisma.commerceMpConnection.updateMany({
      where: {
        id: connectionId,
        environment: this.env,
        status: { in: ['CONNECTED', 'EXPIRED'] },
        refreshTokenEnc: { not: null },
        OR: [{ refreshLeaseUntil: null }, { refreshLeaseUntil: { lt: now } }],
      },
      data: { refreshLeaseUntil: new Date(now.getTime() + LEASE_MS) },
    });
    if (claimed.count !== 1) {
      const conn = await this.prisma.commerceMpConnection.findUnique({
        where: { id: connectionId },
      });
      if (
        !conn ||
        !['CONNECTED', 'EXPIRED'].includes(conn.status) ||
        !conn.refreshTokenEnc
      )
        return 'NOT_APPLICABLE';
      return 'IN_PROGRESS';
    }
    const conn = await this.prisma.commerceMpConnection.findUniqueOrThrow({
      where: { id: connectionId },
    });
    let tokens: MpTokenSet;
    try {
      const refreshToken = config.cipher.decrypt(
        conn.refreshTokenEnc!,
        tokenAad(conn.id, 'refresh', conn.environment),
      );
      tokens = await client.refresh(refreshToken);
    } catch (error) {
      if (
        error instanceof MpOAuthError &&
        error.code === 'PROVIDER_UNAVAILABLE'
      ) {
        const expired = conn.accessTokenExpiresAt
          ? conn.accessTokenExpiresAt <= now
          : false;
        await this.prisma.commerceMpConnection.update({
          where: { id: conn.id },
          data: {
            refreshLeaseUntil: null,
            refreshFailures: { increment: 1 },
            lastErrorCode: 'REFRESH_PROVIDER_UNAVAILABLE',
            lastErrorAt: now,
            ...(expired ? { status: 'EXPIRED' as const } : {}),
          },
        });
        return 'RETRY_LATER';
      }
      const reason =
        error instanceof CredentialDecryptError
          ? 'CREDENTIAL_UNREADABLE'
          : 'REFRESH_REJECTED';
      await this.requireReauth(conn, reason, now);
      return 'REAUTH_REQUIRED';
    }
    if (tokens.userId !== conn.mpUserId) {
      await this.requireReauth(conn, 'REFRESH_ACCOUNT_MISMATCH', now);
      return 'REAUTH_REQUIRED';
    }
    const written = await this.prisma.commerceMpConnection.updateMany({
      where: { id: conn.id, credentialVersion: conn.credentialVersion },
      data: {
        status: 'CONNECTED',
        accessTokenEnc: config.cipher.encrypt(
          tokens.accessToken,
          tokenAad(conn.id, 'access', conn.environment),
        ),
        refreshTokenEnc: tokens.refreshToken
          ? config.cipher.encrypt(
              tokens.refreshToken,
              tokenAad(conn.id, 'refresh', conn.environment),
            )
          : conn.refreshTokenEnc,
        publicKey: tokens.publicKey ?? conn.publicKey,
        encKeyId: config.cipher.activeKeyId,
        accessTokenExpiresAt: new Date(
          now.getTime() + tokens.expiresInSec * 1000,
        ),
        lastRefreshedAt: now,
        refreshLeaseUntil: null,
        refreshFailures: 0,
        lastErrorCode: null,
        lastErrorAt: null,
        credentialVersion: { increment: 1 },
      },
    });
    if (written.count !== 1) {
      // Otra escritura (desconexión, reconexión) ganó mientras renovábamos:
      // los tokens nuevos se descartan sin guardarse.
      return 'NOT_APPLICABLE';
    }
    await this.audit.log({
      action: 'commerce.mercadopago.credentials_refreshed',
      entityType: 'commerce_mp_connection',
      entityId: conn.businessId,
      userId: null,
      businessId: conn.businessId,
      metadata: { environment: conn.environment },
    });
    return 'REFRESHED';
  }

  /** Barrido periódico: renueva lo que vence pronto y marca lo vencido. */
  async refreshDue(now = new Date(), limit = 50) {
    if (!this.config.available) return { refreshed: 0, failed: 0 };
    await this.prisma.commerceMpConnection.updateMany({
      where: {
        environment: this.env,
        status: 'CONNECTED',
        accessTokenExpiresAt: { lte: now },
      },
      data: {
        status: 'EXPIRED',
        lastErrorCode: 'ACCESS_TOKEN_EXPIRED',
        lastErrorAt: now,
      },
    });
    const due = await this.prisma.commerceMpConnection.findMany({
      where: {
        environment: this.env,
        status: { in: ['CONNECTED', 'EXPIRED'] },
        accessTokenExpiresAt: {
          lt: new Date(now.getTime() + REFRESH_BEFORE_MS),
        },
      },
      select: { id: true },
      orderBy: { accessTokenExpiresAt: 'asc' },
      take: limit,
    });
    let refreshed = 0;
    let failed = 0;
    for (const { id } of due) {
      const r = await this.refresh(id, now);
      if (r === 'REFRESHED') refreshed += 1;
      else if (r !== 'IN_PROGRESS') failed += 1;
    }
    return { refreshed, failed };
  }

  /**
   * Mercado Pago dijo que la autorización ya no sirve (401 al usar el token
   * en C4.2, o aviso `mp-connect` de desvinculación en C4.3).
   */
  async markRevoked(
    mpUserId: string,
    reason: 'TOKEN_REJECTED' | 'APP_UNLINKED',
    now = new Date(),
  ) {
    const conns = await this.prisma.commerceMpConnection.findMany({
      where: {
        mpUserId,
        environment: this.env,
        status: { in: ['CONNECTED', 'EXPIRED'] },
      },
    });
    for (const conn of conns) await this.requireReauth(conn, reason, now);
    return conns.length;
  }

  /** Re-cifra con la clave activa todo lo cifrado con claves anteriores. */
  async rotateEncryption(actorUserId: string | null = null, limit = 200) {
    const { config } = this.ready();
    const rows = await this.prisma.commerceMpConnection.findMany({
      where: {
        accessTokenEnc: { not: null },
        encKeyId: { not: config.cipher.activeKeyId },
      },
      take: limit,
    });
    let rotated = 0;
    let unreadable = 0;
    for (const conn of rows) {
      const re = (v: string | null, field: 'access' | 'refresh') =>
        v
          ? config.cipher.encrypt(
              config.cipher.decrypt(
                v,
                tokenAad(conn.id, field, conn.environment),
              ),
              tokenAad(conn.id, field, conn.environment),
            )
          : null;
      let accessTokenEnc: string | null;
      let refreshTokenEnc: string | null;
      try {
        accessTokenEnc = re(conn.accessTokenEnc, 'access');
        refreshTokenEnc = re(conn.refreshTokenEnc, 'refresh');
      } catch {
        // Cifrado con una clave que ya no está en el anillo: no se puede
        // recuperar; esa cuenta tiene que reconectarse.
        unreadable += 1;
        await this.requireReauth(conn, 'CREDENTIAL_UNREADABLE', new Date());
        continue;
      }
      const r = await this.prisma.commerceMpConnection.updateMany({
        where: { id: conn.id, credentialVersion: conn.credentialVersion },
        data: {
          accessTokenEnc,
          refreshTokenEnc,
          encKeyId: config.cipher.activeKeyId,
          credentialVersion: { increment: 1 },
        },
      });
      rotated += r.count;
      if (r.count) {
        await this.audit.log({
          action: 'commerce.mercadopago.encryption_rotated',
          entityType: 'commerce_mp_connection',
          entityId: conn.businessId,
          userId: actorUserId,
          businessId: conn.businessId,
          metadata: {
            fromKeyId: conn.encKeyId,
            toKeyId: config.cipher.activeKeyId,
          },
        });
      }
    }
    return {
      rotated,
      unreadable,
      remaining: rows.length - rotated - unreadable,
    };
  }

  /** Estados vencidos de intentos de vinculación (limpieza). */
  pruneStates(now = new Date(), olderThanDays = 7) {
    return this.prisma.commerceMpOAuthState.deleteMany({
      where: {
        expiresAt: { lt: new Date(now.getTime() - olderThanDays * 86_400_000) },
      },
    });
  }

  private async requireReauth(
    conn: CommerceMpConnection,
    reason: string,
    now: Date,
  ) {
    await this.prisma.commerceMpConnection.update({
      where: { id: conn.id },
      data: {
        ...WIPE,
        status: 'REAUTH_REQUIRED',
        lastErrorCode: reason,
        lastErrorAt: now,
        credentialVersion: { increment: 1 },
      },
    });
    await this.audit.log({
      action: 'commerce.mercadopago.reauth_required',
      entityType: 'commerce_mp_connection',
      entityId: conn.businessId,
      userId: null,
      businessId: conn.businessId,
      metadata: { environment: conn.environment, reason },
    });
  }
}

/** Lo que se borra al desconectar o al perder la autorización. */
const WIPE = {
  accessTokenEnc: null,
  refreshTokenEnc: null,
  publicKey: null,
  encKeyId: null,
  refreshLeaseUntil: null,
} satisfies Prisma.CommerceMpConnectionUpdateInput;

function isUniqueViolation(error: unknown) {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  )
    return true;
  const msg = error instanceof Error ? error.message : '';
  return (
    msg.includes('23505') ||
    msg.includes('commerce_mp_connections_active_account_key')
  );
}
