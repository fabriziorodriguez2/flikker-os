import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { normalizeToE164 } from '../../../common/utils/phone.util';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  FlikkerAccountVerificationsRepository,
  VERIFICATION_RESEND_COOLDOWN_SECONDS,
} from '../../flikker-account/flikker-account-verifications.repository';
import { publicCartEnabled } from '../storefront/storefront-views';
import { StorefrontService } from '../storefront/storefront.service';
import {
  BUYER_SESSION_TTL_DAYS,
  findBuyerSession,
  hashBuyerToken,
  isBuyerTokenFormat,
  newBuyerToken,
} from './buyer-identity';
import {
  BUYER_OTP_SENDER,
  maskPhone,
  type BuyerOtpSender,
} from './buyer-otp.sender';

/** Códigos por tienda cada 10 min (frena un ataque de envíos masivos). */
export const STORE_STARTS_PER_10_MIN = 60;
/** Códigos por teléfono por hora (silencioso: misma respuesta). */
export const PHONE_STARTS_PER_HOUR = 5;

const UNAVAILABLE =
  'El ingreso con Mi Flikker no está disponible en esta tienda.';

/**
 * C5.2 — Login del comprador en UNA tienda con el OTP de Mi Flikker
 * (`FlikkerAccountVerification`, atado a la tienda). Emite una
 * `CommerceBuyerSession` de esa tienda; nunca la sesión global de Mi Flikker.
 *
 * Anti-enumeración: pedir un código responde siempre lo mismo, exista o no la
 * cuenta, haya o no espera entre envíos. Confirmar responde lo mismo ante un
 * código equivocado, vencido, usado o agotado.
 */
@Injectable()
export class BuyerAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storefront: StorefrontService,
    private readonly verifications: FlikkerAccountVerificationsRepository,
    @Optional()
    @Inject(BUYER_OTP_SENDER)
    private readonly sender: BuyerOtpSender | null,
  ) {}

  /** Ingreso por código (C5.2): necesita un envío (solo simulado fuera de producción). */
  available() {
    return Boolean(this.sender) && publicCartEnabled();
  }

  /**
   * "Continuar con Mi Flikker" (C5.3): no manda mensajes, usa la sesión
   * central ya abierta. Sigue atado al carrito público (apagado en
   * producción hasta el lanzamiento).
   */
  connectAvailable() {
    return publicCartEnabled();
  }

  private methods() {
    return { otp: this.available(), miFlikker: this.connectAvailable() };
  }

  /** Tienda publicada con al menos una forma de ingreso disponible. */
  async resolveStore(subdomain: string) {
    if (!this.available() && !this.connectAvailable()) {
      throw new NotFoundException(UNAVAILABLE);
    }
    return this.storefront.resolvePublic(subdomain);
  }

  private async otpStore(subdomain: string) {
    if (!this.available()) throw new NotFoundException(UNAVAILABLE);
    return this.storefront.resolvePublic(subdomain);
  }

  async start(subdomain: string, phone: string, now = new Date()) {
    const store = await this.otpStore(subdomain);
    const phoneE164 = parsePhone(phone);
    const storeStarts = await this.verifications.countStoreStarts(
      store.id,
      new Date(now.getTime() - 10 * 60_000),
    );
    if (storeStarts >= STORE_STARTS_PER_10_MIN) {
      throw new HttpException(
        {
          statusCode: 429,
          code: 'TOO_MANY_REQUESTS',
          message: 'Probá de nuevo en unos minutos.',
          details: { retryAfterSeconds: 120 },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const phoneStarts = await this.verifications.countPhoneStarts(
      phoneE164,
      new Date(now.getTime() - 60 * 60_000),
    );
    if (phoneStarts < PHONE_STARTS_PER_HOUR) {
      const { code } = await this.verifications.startForStore(
        phoneE164,
        store.id,
        now,
      );
      if (code) {
        await this.sender!.send({
          phoneE164,
          code,
          storeName: store.publicName ?? store.business.name,
        });
      }
    }
    return {
      sent: true as const,
      phone: maskPhone(phoneE164),
      // Siempre el mismo valor (la espera de la política): no revela si se
      // mandó un código ni si ese celular tiene cuenta.
      retryAfterSeconds: VERIFICATION_RESEND_COOLDOWN_SECONDS,
    };
  }

  async confirm(
    subdomain: string,
    phone: string,
    code: string,
    userAgent: string | null,
    now = new Date(),
  ) {
    const store = await this.otpStore(subdomain);
    const phoneE164 = parsePhone(phone);
    const ok = await this.verifications.verifyForStore(
      phoneE164,
      store.id,
      String(code ?? '').trim(),
      now,
    );
    if (!ok) {
      throw new HttpException(
        {
          statusCode: 401,
          code: 'CODE_INVALID',
          message: 'El código no es correcto o venció. Pedí uno nuevo.',
        },
        HttpStatus.UNAUTHORIZED,
      );
    }
    const account = await this.getOrCreateAccount(phoneE164);
    return this.issueSession(store, account.id, phoneE164, userAgent, now);
  }

  /**
   * Emite la sesión de comprador de ESTA tienda para una cuenta cuya
   * identidad ya se probó (código de la tienda en C5.2, o la sesión central
   * de Mi Flikker + autorización explícita en C5.3). Nunca crea la sesión
   * global de Mi Flikker.
   */
  async issueSession(
    store: { id: string; businessId: string },
    flikkerAccountId: string,
    phoneE164: string,
    userAgent: string | null,
    now = new Date(),
  ) {
    const token = newBuyerToken();
    const expiresAt = new Date(
      now.getTime() + BUYER_SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
    );
    await this.prisma.commerceBuyerSession.create({
      data: {
        businessId: store.businessId,
        storeId: store.id,
        flikkerAccountId,
        tokenHash: hashBuyerToken(token),
        userAgent: userAgent?.slice(0, 300) ?? null,
        expiresAt,
      },
    });
    return {
      token,
      expiresAt: expiresAt.toISOString(),
      buyer: await this.buyerView(
        store.businessId,
        flikkerAccountId,
        phoneE164,
      ),
    };
  }

  /** Estado de la sesión y datos para precargar el checkout. */
  async session(subdomain: string, token: unknown) {
    const store = await this.resolveStore(subdomain);
    const identity = await findBuyerSession(this.prisma, token, store.id);
    if (!identity) {
      return { authenticated: false as const, methods: this.methods() };
    }
    return {
      authenticated: true as const,
      methods: this.methods(),
      expiresAt: identity.expiresAt.toISOString(),
      buyer: await this.buyerView(
        store.businessId,
        identity.flikkerAccountId,
        identity.phoneE164,
      ),
    };
  }

  async logout(subdomain: string, token: unknown) {
    const store = await this.storefront
      .resolvePublic(subdomain)
      .catch(() => null);
    if (store && isBuyerTokenFormat(token)) {
      await this.prisma.commerceBuyerSession.updateMany({
        where: {
          tokenHash: hashBuyerToken(token),
          storeId: store.id,
          revokedAt: null,
        },
        data: { revokedAt: new Date(), revokeReason: 'LOGOUT' },
      });
    }
    return { ok: true as const };
  }

  /**
   * Lo que el comprador ve de sí mismo: su celular (verificado) y, si ya es
   * cliente de este negocio, su nombre y email para precargar. Nada de otros
   * negocios.
   */
  private async buyerView(
    businessId: string,
    flikkerAccountId: string,
    phoneE164: string,
  ) {
    const customer = await this.prisma.customer.findFirst({
      where: { businessId, flikkerAccountId, isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { name: true, email: true },
    });
    return {
      phoneE164,
      phoneMasked: maskPhone(phoneE164),
      name: customer?.name ?? null,
      email: customer?.email ?? null,
    };
  }

  private async getOrCreateAccount(phoneE164: string) {
    const existing = await this.prisma.flikkerAccount.findUnique({
      where: { phoneE164 },
      select: { id: true },
    });
    if (existing) return existing;
    try {
      return await this.prisma.flikkerAccount.create({
        data: { phoneE164 },
        select: { id: true },
      });
    } catch (error) {
      const raced = await this.prisma.flikkerAccount.findUnique({
        where: { phoneE164 },
        select: { id: true },
      });
      if (raced) return raced;
      throw error;
    }
  }
}

function parsePhone(phone: unknown) {
  try {
    return normalizeToE164(typeof phone === 'string' ? phone : '');
  } catch {
    throw new BadRequestException('Revisá el número de celular.');
  }
}
