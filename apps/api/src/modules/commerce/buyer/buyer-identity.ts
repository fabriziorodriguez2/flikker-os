import { HttpException, HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';

/**
 * C5.2 — Identidad del comprador de una tienda: tokens de sesión y
 * resolución del `Customer` del negocio. Funciones sobre un cliente de Prisma
 * (o una transacción): las usa el login y la colocación del pedido, dentro de
 * su misma transacción.
 */
export const BUYER_SESSION_TTL_DAYS = 30;
const TOUCH_EVERY_MS = 10 * 60 * 1000;
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

export const newBuyerToken = () => randomBytes(32).toString('base64url');
export const hashBuyerToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');
export const isBuyerTokenFormat = (token: unknown): token is string =>
  typeof token === 'string' && TOKEN_FORMAT.test(token);

type Db = Pick<
  Prisma.TransactionClient,
  'commerceBuyerSession' | 'customer' | '$executeRaw'
>;

export interface BuyerIdentity {
  sessionId: string;
  flikkerAccountId: string;
  phoneE164: string;
  expiresAt: Date;
}

/**
 * Sesión vigente de ESTA tienda (no revocada, no vencida). Un token de otra
 * tienda, con otro formato o inexistente responde igual: null.
 */
export async function findBuyerSession(
  db: Db,
  token: unknown,
  storeId: string,
  now: Date = new Date(),
): Promise<BuyerIdentity | null> {
  if (!isBuyerTokenFormat(token)) return null;
  const session = await db.commerceBuyerSession.findUnique({
    where: { tokenHash: hashBuyerToken(token) },
    select: {
      id: true,
      storeId: true,
      revokedAt: true,
      expiresAt: true,
      lastSeenAt: true,
      flikkerAccount: { select: { id: true, phoneE164: true } },
    },
  });
  if (
    !session ||
    session.storeId !== storeId ||
    session.revokedAt ||
    session.expiresAt <= now
  ) {
    return null;
  }
  if (now.getTime() - session.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
    await db.commerceBuyerSession.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { lastSeenAt: now },
    });
  }
  return {
    sessionId: session.id,
    flikkerAccountId: session.flikkerAccount.id,
    phoneE164: session.flikkerAccount.phoneE164,
    expiresAt: session.expiresAt,
  };
}

/** Se pidió comprar con sesión y la sesión ya no vale: nunca se sigue como invitado en silencio. */
export class BuyerSessionInvalid extends HttpException {
  constructor() {
    super(
      {
        statusCode: 401,
        code: 'BUYER_SESSION_INVALID',
        message:
          'Tu sesión en esta tienda venció. Ingresá de nuevo o seguí como invitado.',
      },
      HttpStatus.UNAUTHORIZED,
    );
  }
}

/**
 * El `Customer` de este negocio para una cuenta con el teléfono PROBADO por
 * OTP. Mismo criterio que `FlikkerAccountService.linkExistingCustomers`:
 *   1. el que ya está vinculado a la cuenta;
 *   2. si no, los clientes del negocio con ese MISMO teléfono y sin cuenta se
 *      vinculan (el teléfono está probado, no escrito en un formulario);
 *   3. si no hay ninguno, se crea uno (`origin = 'commerce'`).
 * Un lock transaccional por negocio + teléfono serializa colocaciones
 * simultáneas: nunca dos `Customer` para la misma persona.
 *
 * NUNCA se llama con un teléfono escrito en el checkout.
 */
export async function resolveBuyerCustomer(
  db: Db,
  input: {
    businessId: string;
    flikkerAccountId: string;
    verifiedPhoneE164: string;
    name: string;
    email: string | null;
  },
): Promise<{ customerId: string; created: boolean; linked: number }> {
  const scope = { businessId: input.businessId, isActive: true };
  const linkedAlready = await db.customer.findFirst({
    where: { ...scope, flikkerAccountId: input.flikkerAccountId },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (linkedAlready) {
    return { customerId: linkedAlready.id, created: false, linked: 0 };
  }

  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`commerce-buyer-customer:${input.businessId}:${input.verifiedPhoneE164}`}))`;
  const linked = await db.customer.updateMany({
    where: {
      ...scope,
      phoneE164: input.verifiedPhoneE164,
      flikkerAccountId: null,
    },
    data: { flikkerAccountId: input.flikkerAccountId },
  });
  const existing = await db.customer.findFirst({
    where: { ...scope, flikkerAccountId: input.flikkerAccountId },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (existing) {
    return { customerId: existing.id, created: false, linked: linked.count };
  }
  const created = await db.customer.create({
    data: {
      businessId: input.businessId,
      name: input.name.trim().slice(0, 120) || 'Cliente',
      phoneE164: input.verifiedPhoneE164,
      email: input.email,
      origin: 'commerce',
      flikkerAccountId: input.flikkerAccountId,
    },
    select: { id: true },
  });
  return { customerId: created.id, created: true, linked: 0 };
}
