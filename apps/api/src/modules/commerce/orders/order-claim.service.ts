import {
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import type { CommerceOrder } from '@prisma/client';
import { randomInt } from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  FlikkerAccountVerificationsRepository,
  VERIFICATION_RESEND_COOLDOWN_SECONDS,
} from '../../flikker-account/flikker-account-verifications.repository';
import { BuyerAuthService } from '../buyer/buyer-auth.service';
import { resolveBuyerCustomer } from '../buyer/buyer-identity';
import {
  BUYER_OTP_SENDER,
  maskPhone,
  type BuyerOtpSender,
} from '../buyer/buyer-otp.sender';
import { CommerceLoyaltyService } from '../loyalty/commerce-loyalty.service';
import { CLAIM_WINDOW_DAYS } from '../loyalty/loyalty-rules';
import { recordOrderEvent } from './order-events';
import { OrderTrackingService } from './order-tracking.service';

/** Códigos de reclamo por pedido por hora (además de los límites por IP y por teléfono). */
export const CLAIM_STARTS_PER_ORDER_PER_HOUR = 5;
/** Códigos por teléfono por hora, sumando todos los ámbitos (silencioso). */
export const CLAIM_PHONE_STARTS_PER_HOUR = 5;
const CLOSED = ['CANCELLED', 'REJECTED', 'EXPIRED'];
const RECEIPT_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export type ClaimState =
  /** El reclamo no existe en este entorno (sin envío de códigos o sin compras públicas). */
  | 'UNAVAILABLE'
  | 'AVAILABLE'
  /** Ya está sumada a Mi Flikker (por quien sea: no se dice a quién). */
  | 'LINKED'
  /** Pasaron más de 30 días desde que se completó. */
  | 'EXPIRED'
  /** Cancelado/rechazado, o sin un celular declarado como del comprador. */
  | 'NOT_ELIGIBLE';

export type NotEligibleReason = 'CLOSED' | 'LEGACY' | 'NO_PURCHASER_PHONE';
export type StampStatus = 'CREDITED' | 'PENDING' | 'NOT_ELIGIBLE' | 'REVERSED';

type OrderRow = Pick<
  CommerceOrder,
  | 'id'
  | 'test'
  | 'status'
  | 'paymentStatus'
  | 'completedAt'
  | 'customerId'
  | 'flikkerAccountId'
  | 'orderedFor'
  | 'purchaserPhoneE164'
>;

/** Estado del reclamo a partir del pedido (puro: lo usan la vista y la confirmación). */
export function claimStateOf(
  order: OrderRow,
  now: Date,
): { state: ClaimState; reason?: NotEligibleReason } {
  if (order.customerId || order.flikkerAccountId) return { state: 'LINKED' };
  if (order.test || CLOSED.includes(order.status)) {
    return { state: 'NOT_ELIGIBLE', reason: 'CLOSED' };
  }
  // Pedido anterior a C5.4: no se sabe si el contacto era el comprador.
  if (!order.orderedFor) return { state: 'NOT_ELIGIBLE', reason: 'LEGACY' };
  // "Para otra persona" sin celular propio: el contacto es de quien recibe.
  if (!order.purchaserPhoneE164) {
    return { state: 'NOT_ELIGIBLE', reason: 'NO_PURCHASER_PHONE' };
  }
  if (
    order.completedAt &&
    now.getTime() - order.completedAt.getTime() > CLAIM_WINDOW_DAYS * 86_400_000
  ) {
    return { state: 'EXPIRED' };
  }
  return { state: 'AVAILABLE' };
}

const notAvailable = (state: ClaimState, reason?: NotEligibleReason) =>
  new ConflictException({
    statusCode: 409,
    code: 'CLAIM_NOT_AVAILABLE',
    message:
      state === 'LINKED'
        ? 'Esta compra ya está sumada a Mi Flikker.'
        : state === 'EXPIRED'
          ? 'Pasó el plazo para sumar esta compra.'
          : 'Esta compra no se puede sumar a Mi Flikker.',
    details: { state, ...(reason ? { reason } : {}) },
  });

const codeError = (code: 'CODE_INVALID' | 'CODE_EXPIRED') =>
  new HttpException(
    {
      statusCode: 401,
      code,
      message:
        code === 'CODE_EXPIRED'
          ? 'El código venció o se usaron todos los intentos. Pedí uno nuevo.'
          : 'El código no es correcto. Revisalo y probá de nuevo.',
    },
    HttpStatus.UNAUTHORIZED,
  );

/**
 * C5.4 — Reclamar una compra hecha como invitado.
 *
 * Requiere, todo junto:
 *  - el enlace privado de seguimiento (token): el número de pedido o un
 *    teléfono nunca alcanzan;
 *  - confirmación explícita;
 *  - un código enviado SOLO al celular que quien compró declaró como suyo al
 *    comprar (`purchaser_phone_e164`, fijo por trigger). Nunca al contacto de
 *    un pedido "para otra persona", ni a un número que se escriba al reclamar;
 *  - un pedido real, abierto o completado, sin vincular y dentro de los 30
 *    días desde `completedAt` (validado dentro de la transacción).
 *
 * La vinculación es atómica (pedido bloqueado + escritura condicional +
 * comprobante con `order_id` único) y deja un evento `buyer_linked` en el
 * outbox en la misma transacción: si el proceso se cae después de vincular,
 * el worker evalúa el sello igual (C5.1, idempotente). Vincular no es acreditar.
 */
@Injectable()
export class OrderClaimService {
  private readonly logger = new Logger(OrderClaimService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tracking: OrderTrackingService,
    private readonly verifications: FlikkerAccountVerificationsRepository,
    private readonly buyerAuth: BuyerAuthService,
    private readonly loyalty: CommerceLoyaltyService,
    @Optional()
    @Inject(BUYER_OTP_SENDER)
    private readonly sender: BuyerOtpSender | null,
  ) {}

  /** Mismo interruptor que el login por código: sin envío (producción hoy), no existe. */
  available() {
    return Boolean(this.sender) && this.buyerAuth.available();
  }

  private async resolve(subdomain: string, token: string, now: Date) {
    const store = await this.tracking.publicStore(subdomain);
    // Misma resolución que el seguimiento: hash del token + tienda; inválido,
    // de otra tienda o de prueba responde igual que inexistente (404/410).
    const order = await this.tracking.find(store, token, 'public', now);
    return { store, order };
  }

  async view(subdomain: string, token: string, now = new Date()) {
    // El enlace se valida siempre (un token inválido nunca recibe "no disponible").
    const { order } = await this.resolve(subdomain, token, now);
    if (!this.available()) return { state: 'UNAVAILABLE' as const };
    const { state, reason } = claimStateOf(order, now);
    if (state === 'LINKED') {
      return { state, stamp: await this.stampStatus(order.id) };
    }
    if (state !== 'AVAILABLE') return { state, ...(reason ? { reason } : {}) };
    return {
      state,
      phone: maskPhone(order.purchaserPhoneE164!),
      completed: order.status === 'COMPLETED' && order.paymentStatus === 'PAID',
      windowDays: CLAIM_WINDOW_DAYS,
    };
  }

  /** Confirmación explícita → código al celular declarado del comprador. */
  async start(subdomain: string, token: string, now = new Date()) {
    const { store, order } = await this.resolve(subdomain, token, now);
    if (!this.available()) throw notAvailable('UNAVAILABLE');
    const { state, reason } = claimStateOf(order, now);
    if (state !== 'AVAILABLE') throw notAvailable(state, reason);
    const phoneE164 = order.purchaserPhoneE164!;
    const hourAgo = new Date(now.getTime() - 60 * 60_000);
    const perOrder = await this.verifications.countOrderStarts(
      order.id,
      hourAgo,
    );
    if (perOrder >= CLAIM_STARTS_PER_ORDER_PER_HOUR) {
      const oldest = await this.verifications.oldestOrderStart(
        order.id,
        hourAgo,
      );
      const freesAt = (oldest ?? now).getTime() + 60 * 60_000;
      throw new HttpException(
        {
          statusCode: 429,
          code: 'TOO_MANY_REQUESTS',
          message: 'Pediste muchos códigos. Probá de nuevo en un rato.',
          details: {
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((freesAt - now.getTime()) / 1000),
            ),
          },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const perPhone = await this.verifications.countPhoneStarts(
      phoneE164,
      new Date(now.getTime() - 60 * 60_000),
    );
    // Por teléfono: silencioso (misma respuesta), como en el login.
    if (perPhone < CLAIM_PHONE_STARTS_PER_HOUR) {
      const { code } = await this.verifications.startForOrder(
        phoneE164,
        order.id,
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
      // La espera de la política, siempre igual (se haya mandado o no).
      retryAfterSeconds: VERIFICATION_RESEND_COOLDOWN_SECONDS,
    };
  }

  async confirm(
    subdomain: string,
    token: string,
    code: string,
    now = new Date(),
  ) {
    const { order } = await this.resolve(subdomain, token, now);
    if (!this.available()) throw notAvailable('UNAVAILABLE');
    const before = claimStateOf(order, now);
    if (before.state !== 'AVAILABLE') {
      throw notAvailable(before.state, before.reason);
    }
    const phoneE164 = order.purchaserPhoneE164!;
    const ok = await this.verifications.verifyForOrder(
      phoneE164,
      order.id,
      String(code ?? '').trim(),
      now,
    );
    if (!ok) {
      const live = await this.verifications.hasLiveOrderCode(order.id, now);
      throw codeError(live ? 'CODE_INVALID' : 'CODE_EXPIRED');
    }

    const claim = await this.prisma.$transaction(async (tx) => {
      // Pedido bloqueado y releído: estado, vínculo y plazo se deciden acá,
      // con la hora de la confirmación (no la del worker).
      await tx.$queryRaw`SELECT id FROM commerce_orders WHERE id = ${order.id} FOR UPDATE`;
      const row = await tx.commerceOrder.findUniqueOrThrow({
        where: { id: order.id },
      });
      const current = claimStateOf(row, now);
      if (current.state !== 'AVAILABLE') {
        throw notAvailable(current.state, current.reason);
      }
      // El celular verificado TIENE que ser el declarado al comprar (fijo).
      if (row.purchaserPhoneE164 !== phoneE164)
        throw notAvailable('NOT_ELIGIBLE');

      await tx.$executeRaw`
        INSERT INTO flikker_accounts (id, phone_e164, created_at, updated_at)
        VALUES (gen_random_uuid(), ${phoneE164}, ${now}, ${now})
        ON CONFLICT (phone_e164) DO NOTHING`;
      const account = await tx.flikkerAccount.findUniqueOrThrow({
        where: { phoneE164 },
        select: { id: true },
      });
      // Con "para otra persona", nombre y email del pedido son de quien recibe.
      const self = row.orderedFor === 'SELF';
      const { customerId } = await resolveBuyerCustomer(tx, {
        businessId: row.businessId,
        flikkerAccountId: account.id,
        verifiedPhoneE164: phoneE164,
        name: self ? row.buyerName : 'Cliente de la tienda online',
        email: self ? row.buyerEmail : null,
      });
      const linked = await tx.commerceOrder.updateMany({
        where: { id: row.id, customerId: null, flikkerAccountId: null },
        data: {
          customerId,
          flikkerAccountId: account.id,
          buyerLinkedAt: now,
        },
      });
      if (linked.count !== 1) throw notAvailable('LINKED');
      const created = await tx.commerceOrderClaim.create({
        data: {
          businessId: row.businessId,
          storeId: row.storeId,
          orderId: row.id,
          flikkerAccountId: account.id,
          customerId,
          phoneE164,
          receipt: newReceipt(),
          createdAt: now,
        },
        select: { id: true, receipt: true, createdAt: true },
      });
      await recordOrderEvent(
        tx,
        { ...row, customerId, flikkerAccountId: account.id },
        {
          type: 'buyer_linked',
          actorType: 'BUYER',
          reason: 'CLAIM',
          metadata: { claimId: created.id },
        },
        now,
      );
      return created;
    });

    // Evaluación inmediata para mostrar el resultado. Si falla o el proceso
    // se cae acá, el evento `buyer_linked` del outbox la hace igual.
    try {
      await this.loyalty.reconcileOrder(order.id, `claim:${claim.id}`, now);
    } catch (error) {
      this.logger.warn(
        `Reclamo ${claim.id}: la evaluación del sello queda para el worker (${(error as Error).name})`,
      );
    }
    return {
      state: 'LINKED' as const,
      receipt: claim.receipt,
      linkedAt: claim.createdAt.toISOString(),
      stamp: await this.stampStatus(order.id),
    };
  }

  /** Estado de la acreditación, aparte del vínculo (vincular no es acreditar). */
  private async stampStatus(orderId: string): Promise<{
    status: StampStatus;
    reason: string | null;
  }> {
    const credit = await this.prisma.commerceLoyaltyCredit.findUnique({
      where: { orderId },
      select: { status: true, reason: true },
    });
    if (!credit) return { status: 'PENDING', reason: null };
    return { status: credit.status as StampStatus, reason: credit.reason };
  }
}

function newReceipt(): string {
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += RECEIPT_ALPHABET[randomInt(0, RECEIPT_ALPHABET.length)];
  }
  return `RC-${out}`;
}
