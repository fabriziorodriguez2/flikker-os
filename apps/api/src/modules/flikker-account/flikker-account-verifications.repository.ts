import { Injectable } from '@nestjs/common';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

export const VERIFICATION_TTL_MINUTES = 10;
export const VERIFICATION_MAX_ATTEMPTS = 5;
export const VERIFICATION_RESEND_COOLDOWN_SECONDS = 60;

function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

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

  async start(phoneE164: string, now: Date = new Date()): Promise<StartResult> {
    const cooldownStart = new Date(
      now.getTime() - VERIFICATION_RESEND_COOLDOWN_SECONDS * 1000,
    );
    const recent = await this.prisma.flikkerAccountVerification.findFirst({
      where: { phoneE164, createdAt: { gt: cooldownStart } },
      select: { id: true },
    });
    if (recent) return { code: null, sent: false };

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.prisma.flikkerAccountVerification.create({
      data: {
        phoneE164,
        codeHash: hashCode(code),
        expiresAt: new Date(now.getTime() + VERIFICATION_TTL_MINUTES * 60_000),
      },
    });
    return { code, sent: true };
  }

  async verify(
    phoneE164: string,
    code: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    const record = await this.prisma.flikkerAccountVerification.findFirst({
      // C5.2 — Solo códigos de Mi Flikker: uno pedido en una tienda no sirve acá.
      where: { phoneE164, consumedAt: null, storeId: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, codeHash: true, expiresAt: true, attempts: true },
    });

    if (!record) return false;
    if (record.expiresAt <= now) return false;
    if (record.attempts >= VERIFICATION_MAX_ATTEMPTS) return false;

    const matches = record.codeHash === hashCode(code);
    if (!matches) {
      await this.prisma.flikkerAccountVerification.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 } },
      });
      return false;
    }

    await this.prisma.flikkerAccountVerification.update({
      where: { id: record.id },
      data: { attempts: { increment: 1 }, consumedAt: now },
    });
    return true;
  }

  // ── C5.2 — Login de comprador en una tienda ───────────────────────────────

  /**
   * Igual que `start` (mismo código de 6 dígitos, TTL, espera entre envíos por
   * teléfono), pero el código queda atado a la tienda. Los límites por tienda
   * y por hora los aplica `BuyerAuthService` antes de llamar acá.
   */
  async startForStore(
    phoneE164: string,
    storeId: string,
    now: Date = new Date(),
  ): Promise<StartResult> {
    const cooldownStart = new Date(
      now.getTime() - VERIFICATION_RESEND_COOLDOWN_SECONDS * 1000,
    );
    const recent = await this.prisma.flikkerAccountVerification.findFirst({
      where: { phoneE164, createdAt: { gt: cooldownStart } },
      select: { id: true },
    });
    if (recent) return { code: null, sent: false };
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.prisma.flikkerAccountVerification.create({
      data: {
        phoneE164,
        storeId,
        codeHash: hashCode(code),
        expiresAt: new Date(now.getTime() + VERIFICATION_TTL_MINUTES * 60_000),
      },
    });
    return { code, sent: true };
  }

  /**
   * Verificación endurecida para la tienda:
   *  - solo el último código vigente de ESA tienda;
   *  - el intento se reserva ANTES de comparar, con una escritura condicional
   *    (`attempts < MAX`): N intentos en paralelo nunca superan el máximo;
   *  - comparación en tiempo constante;
   *  - consumo condicional (`consumed_at IS NULL`): dos confirmaciones
   *    simultáneas con el código correcto → solo una gana.
   */
  async verifyForStore(
    phoneE164: string,
    storeId: string,
    code: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    if (!/^\d{6}$/.test(code)) return false;
    const record = await this.prisma.flikkerAccountVerification.findFirst({
      where: { phoneE164, storeId, consumedAt: null },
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
