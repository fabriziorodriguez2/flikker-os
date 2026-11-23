import {
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { FlikkerAccountSessionsRepository } from '../../flikker-account/flikker-account-sessions.repository';
import { commerceStoreDomain } from '../commerce.service';
import { subdomainProblem } from '../subdomain';
import { BuyerAuthService } from './buyer-auth.service';
import { maskPhone } from './buyer-otp.sender';

/** Vida del código de autorización (máximo; la base lo exige con un CHECK). */
export const AUTH_CODE_TTL_MS = 60_000;
/** Códigos que una cuenta puede pedir cada 10 minutos. */
export const AUTH_CODES_PER_10_MIN = 20;

const B64URL_43 = /^[A-Za-z0-9_-]{43}$/;
/** RFC 7636: 43–128 caracteres no reservados. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

const sha256Hex = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/** `code_challenge` S256 a partir del `code_verifier` (RFC 7636 §4.2). */
export const pkceChallenge = (verifier: string) =>
  createHash('sha256').update(verifier).digest('base64url');

/**
 * La vuelta a la tienda NUNCA viene del navegador: se deriva del subdominio
 * registrado de la tienda y del dominio configurado. En desarrollo (y solo
 * ahí) `COMMERCE_STORE_DEV_ORIGIN_PORT` arma `http://{sub}.localhost:{port}`.
 */
export function storeReturnUrl(
  subdomain: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (subdomainProblem(subdomain)) throw new NotFoundException();
  const port = env.COMMERCE_STORE_DEV_ORIGIN_PORT?.trim();
  if (env.NODE_ENV !== 'production' && port && /^\d{2,5}$/.test(port)) {
    return `http://${subdomain}.localhost:${port}/cuenta/vuelta`;
  }
  return `https://${subdomain}.${commerceStoreDomain()}/cuenta/vuelta`;
}

const INVALID_GRANT = () =>
  new HttpException(
    {
      statusCode: 400,
      code: 'INVALID_GRANT',
      message: 'La conexión venció o no es válida. Probá de nuevo.',
    },
    HttpStatus.BAD_REQUEST,
  );

/**
 * C5.3 — "Continuar con Mi Flikker". Código de autorización + PKCE con Mi
 * Flikker como emisor:
 *  - el host central (con la sesión global) autoriza UNA tienda y recibe un
 *    código de un solo uso, 60 s, solo el hash en la base, atado a la cuenta,
 *    a la tienda y al `code_challenge`;
 *  - el servidor de la tienda canjea código + `code_verifier` y recibe una
 *    `CommerceBuyerSession` de ESA tienda. La sesión global nunca sale del
 *    host central;
 *  - autorizar no da consentimiento promocional (no toca `ConsentRecord`).
 */
@Injectable()
export class BuyerConnectService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: BuyerAuthService,
    private readonly accountSessions: FlikkerAccountSessionsRepository,
  ) {}

  private async account(accountSession: string | undefined) {
    const live = await this.accountSessions.resolveLive(accountSession ?? '');
    if (!live) throw new UnauthorizedException('No session');
    const account = await this.prisma.flikkerAccount.findUnique({
      where: { id: live.flikkerAccountId },
      select: { id: true, phoneE164: true },
    });
    if (!account) throw new UnauthorizedException('No session');
    return account;
  }

  private async connectStore(subdomain: string) {
    if (!this.auth.connectAvailable()) throw new NotFoundException();
    if (subdomainProblem(subdomain)) throw new NotFoundException();
    return this.auth.resolveStore(subdomain);
  }

  /** Lo que muestra la pantalla de consentimiento en el host central. */
  async view(subdomain: string, accountSession: string | undefined) {
    const account = await this.account(accountSession);
    const store = await this.connectStore(subdomain);
    const customer = await this.prisma.customer.findFirst({
      where: {
        flikkerAccountId: account.id,
        isActive: true,
        name: { not: '' },
      },
      orderBy: { updatedAt: 'desc' },
      select: { name: true },
    });
    const existing = await this.prisma.commerceBuyerSession.count({
      where: {
        flikkerAccountId: account.id,
        storeId: store.id,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    return {
      store: {
        name: store.publicName ?? store.business.name,
        subdomain: store.subdomain,
      },
      account: {
        phoneMasked: maskPhone(account.phoneE164),
        firstName: customer?.name?.trim().split(/\s+/)[0] ?? null,
      },
      alreadyConnected: existing > 0,
      /** Para "Cancelar": la misma vuelta derivada en el servidor, sin código. */
      redirectUri: storeReturnUrl(store.subdomain!),
    };
  }

  /** La persona confirmó: código para ESTA tienda + vuelta derivada en el servidor. */
  async authorize(
    subdomain: string,
    accountSession: string | undefined,
    codeChallenge: string,
    method: string,
    now = new Date(),
  ) {
    const account = await this.account(accountSession);
    if (method !== 'S256' || !B64URL_43.test(codeChallenge)) {
      throw INVALID_GRANT();
    }
    const store = await this.connectStore(subdomain);
    const recent = await this.prisma.commerceBuyerAuthCode.count({
      where: {
        flikkerAccountId: account.id,
        createdAt: { gte: new Date(now.getTime() - 10 * 60_000) },
      },
    });
    if (recent >= AUTH_CODES_PER_10_MIN) {
      throw new HttpException(
        {
          statusCode: 429,
          code: 'TOO_MANY_REQUESTS',
          message: 'Probá de nuevo en unos minutos.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const code = randomBytes(32).toString('base64url');
    await this.prisma.commerceBuyerAuthCode.create({
      data: {
        businessId: store.businessId,
        storeId: store.id,
        flikkerAccountId: account.id,
        codeHash: sha256Hex(code),
        codeChallenge,
        createdAt: now,
        expiresAt: new Date(now.getTime() + AUTH_CODE_TTL_MS),
      },
    });
    return { code, redirectUri: storeReturnUrl(store.subdomain!) };
  }

  /**
   * Canje en el servidor de la tienda. Orden deliberado:
   *  1. consumo condicional (no consumido y no vencido): un código sirve una
   *     sola vez, aunque lleguen canjes simultáneos;
   *  2. recién después se comparan tienda y PKCE: un intento con verificador
   *     equivocado o desde otra tienda quema el código (sin fuerza bruta).
   * Todas las fallas responden igual.
   */
  async exchange(
    subdomain: string,
    code: unknown,
    verifier: unknown,
    userAgent: string | null,
    now = new Date(),
  ) {
    if (typeof code !== 'string' || !B64URL_43.test(code))
      throw INVALID_GRANT();
    if (typeof verifier !== 'string' || !VERIFIER.test(verifier)) {
      throw INVALID_GRANT();
    }
    const store = await this.connectStore(subdomain);
    const codeHash = sha256Hex(code);
    const consumed = await this.prisma.commerceBuyerAuthCode.updateMany({
      where: { codeHash, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    if (consumed.count !== 1) throw INVALID_GRANT();
    const row = await this.prisma.commerceBuyerAuthCode.findUnique({
      where: { codeHash },
      select: {
        storeId: true,
        codeChallenge: true,
        flikkerAccount: { select: { id: true, phoneE164: true } },
      },
    });
    if (!row || row.storeId !== store.id) throw INVALID_GRANT();
    const expected = Buffer.from(row.codeChallenge);
    const given = Buffer.from(pkceChallenge(verifier));
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw INVALID_GRANT();
    }
    return this.auth.issueSession(
      store,
      row.flikkerAccount.id,
      row.flikkerAccount.phoneE164,
      userAgent,
      now,
    );
  }

  // ── Mi Flikker → Cuenta → Tiendas conectadas ───────────────────────────────

  async listStores(accountSession: string | undefined, now = new Date()) {
    const account = await this.account(accountSession);
    const since = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    const rows = await this.prisma.commerceBuyerSession.findMany({
      where: {
        flikkerAccountId: account.id,
        OR: [
          { revokedAt: null, expiresAt: { gt: now } },
          { createdAt: { gte: since } },
        ],
      },
      orderBy: [
        { revokedAt: { sort: 'asc', nulls: 'first' } },
        { lastSeenAt: 'desc' },
      ],
      take: 50,
      select: {
        id: true,
        createdAt: true,
        lastSeenAt: true,
        expiresAt: true,
        revokedAt: true,
        store: {
          select: {
            publicName: true,
            subdomain: true,
            business: { select: { name: true } },
          },
        },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      storeName: r.store.publicName ?? r.store.business.name,
      subdomain: r.store.subdomain,
      connectedAt: r.createdAt.toISOString(),
      lastActivityAt: r.lastSeenAt.toISOString(),
      status: r.revokedAt
        ? ('REVOKED' as const)
        : r.expiresAt <= now
          ? ('EXPIRED' as const)
          : ('ACTIVE' as const),
    }));
  }

  /** Revoca una sesión de tienda de ESTA cuenta (efectivo en el servidor). */
  async revoke(accountSession: string | undefined, sessionId: string) {
    const account = await this.account(accountSession);
    const owned = await this.prisma.commerceBuyerSession.findFirst({
      where: { id: sessionId, flikkerAccountId: account.id },
      select: { id: true },
    });
    if (!owned) throw new NotFoundException();
    await this.prisma.commerceBuyerSession.updateMany({
      where: { id: sessionId, flikkerAccountId: account.id, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: 'ACCOUNT' },
    });
    return { ok: true as const };
  }

  /** "Cerrar todas": todas las sesiones de tienda vigentes de esta cuenta. */
  async revokeAll(accountSession: string | undefined) {
    const account = await this.account(accountSession);
    const { count } = await this.prisma.commerceBuyerSession.updateMany({
      where: { flikkerAccountId: account.id, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: 'ACCOUNT' },
    });
    return { revoked: count };
  }
}
