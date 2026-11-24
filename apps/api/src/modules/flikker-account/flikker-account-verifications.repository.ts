import { Injectable } from '@nestjs/common';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

export const VERIFICATION_TTL_MINUTES = 10;
export const VERIFICATION_MAX_ATTEMPTS = 5;
export const VERIFICATION_RESEND_COOLDOWN_SECONDS = 60;

function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

/**
 * Ámbito de un código. Exactamente uno: Mi Flikker (los dos null), login de
 * una tienda (`storeId`) o reclamo de un pedido (`orderId`, C5.4). La
 * verificación exige el ámbito EXACTO: un código nunca cruza de uno a otro
 * (además, un CHECK en la base impide `store_id` y `order_id` juntos).
 */
interface Scope {
  storeId: string | null;
  orderId: string | null;
}
const CENTRAL: Scope = { storeId: null, orderId: null };

export interface StartResult {
  code: string | null;
  sent: boolean;
}

/**
 * Proves phone ownership before a FlikkerAccount is created or a Customer is
 * linked to one. Copies `CustomerVerificationsRepository`'s exact mechanics
 * (hashed code, 10-minute TTL, 5-attempt cap, 60s resend cooldown) rather
 * than generalizing it: that repository is keyed by `(businessId,
 * customerId)`, which does not exist yet at this point in the flow — this is
 * account-first, phone-first, and runs before any FlikkerAccount exists.
 */
@Injectable()
export class FlikkerAccountVerificationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Código de Mi Flikker (host central). Nunca sirve en una tienda. */
  start(phoneE164: string, now: Date = new Date()): Promise<StartResult> {
    return this.issue(phoneE164, CENTRAL, now);
  }

  /**
   * Verifica un código de Mi Flikker. Usa exactamente el mismo mecanismo
   * endurecido que la tienda (`verifyScoped`), limitado a `store_id IS NULL`:
   * un código pedido en una tienda nunca abre la sesión global.
   */
  verify(phoneE164: string, code: string, now: Date = new Date()) {
    return this.verifyScoped(phoneE164, CENTRAL, code, now);
  }

  // ── C5.2 — Login de comprador en una tienda ───────────────────────────────

  /**
   * Igual que `start` (mismo código de 6 dígitos, TTL, espera entre envíos por
   * teléfono), pero el código queda atado a la tienda. Los límites por tienda
   * y por hora los aplica `BuyerAuthService` antes de llamar acá.
   */
  startForStore(
    phoneE164: string,
    storeId: string,
    now: Date = new Date(),
  ): Promise<StartResult> {
    return this.issue(phoneE164, { storeId, orderId: null }, now);
  }

  /** Verifica un código pedido en ESA tienda. */
  verifyForStore(
    phoneE164: string,
    storeId: string,
    code: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    return this.verifyScoped(phoneE164, { storeId, orderId: null }, code, now);
  }

  // ── C5.4 — Reclamo de un pedido de invitado ───────────────────────────────

  /** Código atado a UN pedido (el teléfono lo decide el servicio, nunca el navegador). */
  startForOrder(
    phoneE164: string,
    orderId: string,
    now: Date = new Date(),
  ): Promise<StartResult> {
    return this.issue(phoneE164, { storeId: null, orderId }, now);
  }

  verifyForOrder(
    phoneE164: string,
    orderId: string,
    code: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    return this.verifyScoped(phoneE164, { storeId: null, orderId }, code, now);
  }

  /** Códigos pedidos para un pedido desde `since` (límite por pedido). */
  countOrderStarts(orderId: string, since: Date) {
    return this.prisma.flikkerAccountVerification.count({
      where: { orderId, createdAt: { gte: since } },
    });
  }

  /** Cuándo se pidió el más viejo dentro de la ventana (para decir cuánto falta). */
  async oldestOrderStart(orderId: string, since: Date): Promise<Date | null> {
    const row = await this.prisma.flikkerAccountVerification.findFirst({
      where: { orderId, createdAt: { gte: since } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    return row?.createdAt ?? null;
  }

  /** ¿Hay un código vigente (sin usar, sin vencer, con intentos) para este pedido? */
  async hasLiveOrderCode(orderId: string, now: Date = new Date()) {
    const live = await this.prisma.flikkerAccountVerification.count({
      where: {
        orderId,
        consumedAt: null,
        expiresAt: { gt: now },
        attempts: { lt: VERIFICATION_MAX_ATTEMPTS },
      },
    });
    return live > 0;
  }

  private async issue(
    phoneE164: string,
    scope: Scope,
    now: Date,
  ): Promise<StartResult> {
    const cooldownStart = new Date(
      now.getTime() - VERIFICATION_RESEND_COOLDOWN_SECONDS * 1000,
    );
    // La espera entre envíos es por teléfono, sin importar el ámbito.
    const recent = await this.prisma.flikkerAccountVerification.findFirst({
      where: { phoneE164, createdAt: { gt: cooldownStart } },
      select: { id: true },
    });
    if (recent) return { code: null, sent: false };
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.prisma.flikkerAccountVerification.create({
      data: {
        phoneE164,
        storeId: scope.storeId,
        orderId: scope.orderId,
        codeHash: hashCode(code),
        expiresAt: new Date(now.getTime() + VERIFICATION_TTL_MINUTES * 60_000),
      },
    });
    return { code, sent: true };
  }

  /**
   * Único mecanismo de verificación (Mi Flikker y tiendas):
   *  - solo el último código vigente de ESE ámbito (`store_id` y `order_id`
   *    exactos; los dos `NULL` para Mi Flikker);
   *  - el intento se reserva ANTES de comparar, con una escritura condicional
   *    (`attempts < MAX`): N intentos en paralelo nunca superan el máximo;
   *  - comparación en tiempo constante;
   *  - consumo condicional (`consumed_at IS NULL`): dos confirmaciones
   *    simultáneas con el código correcto → solo una gana, y un código usado
   *    nunca vuelve a servir.
   */
  private async verifyScoped(
    phoneE164: string,
    scope: Scope,
    code: string,
    now: Date,
  ): Promise<boolean> {
    if (!/^\d{6}$/.test(code)) return false;
    const record = await this.prisma.flikkerAccountVerification.findFirst({
      where: {
        phoneE164,
        storeId: scope.storeId,
        orderId: scope.orderId,
        consumedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, codeHash: true, expiresAt: true },
    });
    if (!record || record.expiresAt <= now) return false;
    const attempt = await this.prisma.flikkerAccountVerification.updateMany({
      where: {
        id: record.id,
        consumedAt: null,
        expiresAt: { gt: now },
        attempts: { lt: VERIFICATION_MAX_ATTEMPTS },
      },
      data: { attempts: { increment: 1 } },
    });
    if (attempt.count !== 1) return false;
    const expected = Buffer.from(record.codeHash, 'hex');
    const given = Buffer.from(hashCode(code), 'hex');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      return false;
    }
    const consumed = await this.prisma.flikkerAccountVerification.updateMany({
      where: { id: record.id, consumedAt: null },
      data: { consumedAt: now },
    });
    return consumed.count === 1;
  }

  /** Códigos pedidos en una tienda desde `since` (límite por tienda). */
  countStoreStarts(storeId: string, since: Date) {
    return this.prisma.flikkerAccountVerification.count({
      where: { storeId, createdAt: { gte: since } },
    });
  }

  /** Códigos pedidos para un teléfono desde `since` (límite por hora). */
  countPhoneStarts(phoneE164: string, since: Date) {
    return this.prisma.flikkerAccountVerification.count({
      where: { phoneE164, createdAt: { gte: since } },
    });
  }
}
