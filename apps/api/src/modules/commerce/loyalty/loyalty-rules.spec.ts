import {
  CLAIM_WINDOW_DAYS,
  decideCredited,
  decideFirstCredit,
  eligibleAmountCents,
  fromCents,
  toCents,
  type OrderFacts,
  type ProgramFacts,
} from './loyalty-rules';

const NOW = new Date('2026-11-22T15:00:00Z');
const order = (o: Partial<OrderFacts> = {}): OrderFacts => ({
  status: 'COMPLETED',
  paymentStatus: 'PAID',
  test: false,
  customerId: 'c1',
  completedAt: new Date('2026-11-21T15:00:00Z'),
  subtotalCents: 50_000,
  discountCents: 0,
  refundedCents: 0,
  ...o,
});
const program = (p: Partial<ProgramFacts> = {}): ProgramFacts => ({
  passActive: true,
  onlineStampsEnabled: true,
  minAmountCents: null,
  ...p,
});

describe('C5.1 — reglas de elegibilidad (puras)', () => {
  it('compra completada, pagada y verificada: suma con su importe elegible', () => {
    expect(decideFirstCredit(order(), program(), NOW)).toEqual({
      kind: 'credit',
      amountCents: 50_000,
    });
  });

  it.each([
    ['prueba', { test: true }, 'not_eligible', 'TEST_ORDER'],
    ['cancelado', { status: 'CANCELLED' }, 'not_eligible', 'ORDER_CLOSED'],
    ['rechazado', { status: 'REJECTED' }, 'not_eligible', 'ORDER_CLOSED'],
    ['vencido', { status: 'EXPIRED' }, 'not_eligible', 'ORDER_CLOSED'],
    [
      'devuelto antes',
      { paymentStatus: 'REFUNDED' },
      'not_eligible',
      'REFUNDED_BEFORE_CREDIT',
    ],
    [
      'sin completar',
      { status: 'PICKED_UP', completedAt: null },
      'pending',
      'NOT_COMPLETED',
    ],
    ['sin cobrar', { paymentStatus: 'PENDING' }, 'pending', 'NOT_PAID'],
    ['invitado', { customerId: null }, 'pending', 'GUEST_ORDER'],
  ] as const)('%s → %s %s', (_l, o, kind, reason) => {
    expect(decideFirstCredit(order(o), program(), NOW)).toEqual({
      kind,
      reason,
    });
  });

  it('configuración del comercio y mínimo', () => {
    expect(
      decideFirstCredit(order(), program({ passActive: false }), NOW),
    ).toEqual({ kind: 'not_eligible', reason: 'PASS_INACTIVE' });
    expect(
      decideFirstCredit(order(), program({ onlineStampsEnabled: false }), NOW),
    ).toEqual({ kind: 'not_eligible', reason: 'ONLINE_STAMPS_DISABLED' });
    expect(
      decideFirstCredit(order(), program({ minAmountCents: 50_001 }), NOW),
    ).toEqual({ kind: 'not_eligible', reason: 'BELOW_MINIMUM' });
    // Exactamente el mínimo alcanza.
    expect(
      decideFirstCredit(order(), program({ minAmountCents: 50_000 }), NOW).kind,
    ).toBe('credit');
  });

  it('el mínimo se mide sobre productos menos descuentos, sin envío', () => {
    expect(
      eligibleAmountCents(
        order({ subtotalCents: 50_000, discountCents: 5_000 }),
      ),
    ).toBe(45_000);
    expect(eligibleAmountCents(order({ refundedCents: 60_000 }))).toBe(0);
    expect(
      eligibleAmountCents(order({ paymentStatus: 'REFUND_PENDING' })),
    ).toBe(0);
  });

  it(`O3: más de ${CLAIM_WINDOW_DAYS} días después de completar ya no suma`, () => {
    const old = new Date(NOW.getTime() - (CLAIM_WINDOW_DAYS + 1) * 86_400_000);
    expect(
      decideFirstCredit(order({ completedAt: old }), program(), NOW),
    ).toEqual({ kind: 'not_eligible', reason: 'CLAIM_WINDOW_EXPIRED' });
  });

  it('una compra ya acreditada: sin cambios, ajuste parcial o reversión', () => {
    const current = { amountCents: 50_000, minAppliedCents: 30_000 };
    expect(decideCredited(order(), current)).toEqual({ kind: 'keep' });
    expect(decideCredited(order({ refundedCents: 10_000 }), current)).toEqual({
      kind: 'adjust',
      amountCents: 40_000,
    });
    expect(decideCredited(order({ refundedCents: 30_000 }), current)).toEqual({
      kind: 'reverse',
      reason: 'PARTIAL_REFUND_BELOW_MINIMUM',
      amountCents: 20_000,
    });
    expect(
      decideCredited(order({ paymentStatus: 'REFUNDED' }), current),
    ).toEqual({ kind: 'reverse', reason: 'FULL_REFUND', amountCents: 0 });
    // Sin mínimo al acreditar: una devolución parcial nunca revierte.
    expect(
      decideCredited(order({ refundedCents: 49_900 }), {
        amountCents: 50_000,
        minAppliedCents: null,
      }),
    ).toEqual({ kind: 'adjust', amountCents: 100 });
  });

  it('dinero en centésimos, sin flotantes', () => {
    expect(toCents('123.45')).toBe(12_345);
    expect(toCents('0.1')).toBe(10);
    expect(toCents('7')).toBe(700);
    expect(fromCents(12_345)).toBe('123.45');
    expect(fromCents(5)).toBe('0.05');
  });
});
