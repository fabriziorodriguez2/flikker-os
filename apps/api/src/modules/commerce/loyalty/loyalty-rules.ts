/**
 * C5.1 — Reglas puras de elegibilidad de una compra online para Flikker Pass.
 *
 * El servicio junta los hechos (pedido, tienda, programa) y esta función
 * decide. Sin base de datos, para poder probar cada regla por separado.
 *
 * Importes en centésimos (enteros): nunca se compara dinero con flotantes.
 */

/** Motivos de una lista cerrada. Se guardan en `commerce_loyalty_credits.reason`. */
export const LOYALTY_REASONS = [
  // Suma
  'ELIGIBLE',
  // Todavía no se puede decidir: se reevalúa con el próximo evento.
  'NOT_COMPLETED',
  'NOT_PAID',
  'GUEST_ORDER',
  'REFUND_PENDING',
  // No suma (final)
  'TEST_ORDER',
  'ORDER_CLOSED',
  'REFUNDED_BEFORE_CREDIT',
  'PASS_INACTIVE',
  'ONLINE_STAMPS_DISABLED',
  'BELOW_MINIMUM',
  'CLAIM_WINDOW_EXPIRED',
  // Reversiones y ajustes
  'FULL_REFUND',
  'PARTIAL_REFUND_BELOW_MINIMUM',
  'PARTIAL_REFUND_KEPT',
] as const;
export type LoyaltyReason = (typeof LOYALTY_REASONS)[number];

/** O3 — Plazo para que una compra de invitado vinculada después sume. */
export const CLAIM_WINDOW_DAYS = 30;

const CLOSED = new Set(['CANCELLED', 'REJECTED', 'EXPIRED']);

export interface OrderFacts {
  status: string;
  paymentStatus: string;
  test: boolean;
  customerId: string | null;
  completedAt: Date | null;
  /** Productos (subtotal), en centésimos. */
  subtotalCents: number;
  discountCents: number;
  /** Devuelto en devoluciones parciales YA confirmadas, en centésimos. */
  refundedCents: number;
  /**
   * Cuándo se vinculó a una identidad verificada (sesión al colocar, o
   * reclamo posterior). Null = vinculado desde el origen (o pedido anterior a
   * la columna): el plazo de reclamo no aplica.
   */
  linkedAt: Date | null;
}

export interface ProgramFacts {
  /** Flikker Pass activo: sellos prendidos y una recompensa elegible. */
  passActive: boolean;
  onlineStampsEnabled: boolean;
  minAmountCents: number | null;
}

/**
 * Importe elegible: productos − descuentos − devuelto, sin envío. Solo cuenta
 * lo devuelto CONFIRMADO: una devolución total confirmada (REFUNDED) lo deja
 * en 0; una pendiente (REFUND_PENDING) todavía no lo cambia, porque puede
 * rechazarse, fallar o cancelarse.
 */
export function eligibleAmountCents(order: OrderFacts): number {
  if (order.paymentStatus === 'REFUNDED') return 0;
  return Math.max(
    0,
    order.subtotalCents - order.discountCents - order.refundedCents,
  );
}

export type FirstDecision =
  | { kind: 'credit'; amountCents: number }
  | {
      kind: 'pending';
      reason: 'NOT_COMPLETED' | 'NOT_PAID' | 'GUEST_ORDER' | 'REFUND_PENDING';
    }
  | { kind: 'not_eligible'; reason: LoyaltyReason };

/**
 * Primera decisión sobre una compra que todavía no sumó. Orden de las reglas:
 * primero lo que nunca cambia (prueba), después lo que puede cambiar (estado,
 * cobro, identidad) y al final la configuración del comercio.
 */
export function decideFirstCredit(
  order: OrderFacts,
  program: ProgramFacts,
): FirstDecision {
  if (order.test) return { kind: 'not_eligible', reason: 'TEST_ORDER' };
  if (CLOSED.has(order.status)) {
    return { kind: 'not_eligible', reason: 'ORDER_CLOSED' };
  }
  if (order.paymentStatus === 'REFUNDED') {
    // Devolución confirmada antes de acreditar (eventos desordenados): nunca suma.
    return { kind: 'not_eligible', reason: 'REFUNDED_BEFORE_CREDIT' };
  }
  if (order.paymentStatus === 'REFUND_PENDING') {
    // Devolución pendiente: no se otorga todavía, pero tampoco se descarta.
    // Si se rechaza o cancela (vuelve a PAID), el próximo evento la acredita.
    return { kind: 'pending', reason: 'REFUND_PENDING' };
  }
  if (order.status !== 'COMPLETED' || !order.completedAt) {
    return { kind: 'pending', reason: 'NOT_COMPLETED' };
  }
  if (order.paymentStatus !== 'PAID') {
    return { kind: 'pending', reason: 'NOT_PAID' };
  }
  if (!order.customerId) return { kind: 'pending', reason: 'GUEST_ORDER' };
  // O3 — El plazo es del RECLAMO de una compra de invitado: se mide entre que
  // se completó y que se vinculó. Nunca con la hora a la que un worker procesa
  // el evento: una compra con identidad desde el principio no vence.
  if (
    order.linkedAt &&
    order.linkedAt.getTime() - order.completedAt.getTime() >
      CLAIM_WINDOW_DAYS * 24 * 60 * 60 * 1000
  ) {
    return { kind: 'not_eligible', reason: 'CLAIM_WINDOW_EXPIRED' };
  }
  if (!program.passActive) {
    return { kind: 'not_eligible', reason: 'PASS_INACTIVE' };
  }
  if (!program.onlineStampsEnabled) {
    return { kind: 'not_eligible', reason: 'ONLINE_STAMPS_DISABLED' };
  }
  const amountCents = eligibleAmountCents(order);
  if (program.minAmountCents !== null && amountCents < program.minAmountCents) {
    return { kind: 'not_eligible', reason: 'BELOW_MINIMUM' };
  }
  return { kind: 'credit', amountCents };
}

export type CreditedDecision =
  | { kind: 'keep' }
  | { kind: 'adjust'; amountCents: number }
  | {
      kind: 'reverse';
      reason: 'FULL_REFUND' | 'PARTIAL_REFUND_BELOW_MINIMUM';
      amountCents: number;
    };

/**
 * Una compra que ya sumó: ¿la devolución la deja sin sello? Se compara con el
 * mínimo vigente AL ACREDITAR (`minAppliedCents`): cambiar la configuración
 * después no revierte compras viejas.
 */
export function decideCredited(
  order: OrderFacts,
  current: { amountCents: number; minAppliedCents: number | null },
): CreditedDecision {
  const amountCents = eligibleAmountCents(order);
  if (amountCents === current.amountCents) return { kind: 'keep' };
  if (amountCents === 0) {
    return { kind: 'reverse', reason: 'FULL_REFUND', amountCents };
  }
  if (
    current.minAppliedCents !== null &&
    amountCents < current.minAppliedCents
  ) {
    return {
      kind: 'reverse',
      reason: 'PARTIAL_REFUND_BELOW_MINIMUM',
      amountCents,
    };
  }
  return { kind: 'adjust', amountCents };
}

/** "123.45" | Decimal → 12345. */
export function toCents(value: { toString(): string } | null | undefined) {
  if (value === null || value === undefined) return 0;
  const [int, frac = ''] = value.toString().split('.');
  const sign = int.startsWith('-') ? -1 : 1;
  const whole = Math.abs(Number(int));
  return sign * (whole * 100 + Number((frac + '00').slice(0, 2)));
}

export function fromCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
