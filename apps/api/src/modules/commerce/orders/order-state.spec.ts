import {
  ACTION_RULES,
  availableActions,
  canExpire,
  checkAction,
  checkCashConfirmation,
  closePayment,
  deliveryStatus,
  releasesStockOnClose,
  STAFF_ACTIONS,
  type OrderFacts,
  type OrderStatus,
  type PaymentStatus,
} from './order-state';
import { stockDemand } from './order-stock';
import { withdrawalDeadline } from './orders.service';

const ALL_STATUSES: OrderStatus[] = [
  'PENDING_PAYMENT',
  'PENDING_ACCEPTANCE',
  'ACCEPTED',
  'PREPARING',
  'READY_FOR_PICKUP',
  'OUT_FOR_DELIVERY',
  'PICKED_UP',
  'DELIVERED',
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
  'EXPIRED',
];
const pickup = (
  status: OrderStatus,
  paymentStatus: PaymentStatus = 'PENDING',
): OrderFacts => ({
  status,
  paymentStatus,
  fulfillment: 'PICKUP',
});
const delivery = (
  status: OrderStatus,
  paymentStatus: PaymentStatus = 'PENDING',
): OrderFacts => ({
  status,
  paymentStatus,
  fulfillment: 'DELIVERY',
});

describe('máquina de estados del pedido', () => {
  it('recorrido completo de un retiro, paso a paso', () => {
    expect(
      checkAction(pickup('PENDING_ACCEPTANCE'), 'ACCEPT', 'OPERATOR').ok,
    ).toBe(true);
    expect(
      checkAction(pickup('ACCEPTED'), 'START_PREPARING', 'OPERATOR').ok,
    ).toBe(true);
    expect(checkAction(pickup('PREPARING'), 'MARK_READY', 'OPERATOR').ok).toBe(
      true,
    );
    expect(
      checkAction(pickup('READY_FOR_PICKUP'), 'MARK_PICKED_UP', 'OPERATOR').ok,
    ).toBe(true);
    expect(
      checkAction(pickup('PICKED_UP', 'PAID'), 'COMPLETE', 'OPERATOR').ok,
    ).toBe(true);
  });

  it('recorrido completo de un delivery, y "en preparación" se puede saltear', () => {
    expect(checkAction(delivery('ACCEPTED'), 'DISPATCH', 'OPERATOR').ok).toBe(
      true,
    );
    expect(
      checkAction(delivery('OUT_FOR_DELIVERY'), 'MARK_DELIVERED', 'OPERATOR')
        .ok,
    ).toBe(true);
    expect(
      checkAction(delivery('DELIVERED', 'PAID'), 'COMPLETE', 'OWNER').ok,
    ).toBe(true);
    expect(checkAction(pickup('ACCEPTED'), 'MARK_READY', 'OPERATOR').ok).toBe(
      true,
    );
  });

  it('retiro y delivery no comparten pasos', () => {
    expect(
      checkAction(delivery('PREPARING'), 'MARK_READY', 'OWNER'),
    ).toMatchObject({
      ok: false,
      code: 'WRONG_FULFILLMENT',
    });
    expect(checkAction(pickup('PREPARING'), 'DISPATCH', 'OWNER')).toMatchObject(
      {
        ok: false,
        code: 'WRONG_FULFILLMENT',
      },
    );
    expect(
      checkAction(pickup('READY_FOR_PICKUP'), 'MARK_DELIVERED', 'OWNER'),
    ).toMatchObject({
      ok: false,
      code: 'WRONG_FULFILLMENT',
    });
  });

  it('completar exige el pago confirmado', () => {
    expect(
      checkAction(pickup('PICKED_UP', 'PENDING'), 'COMPLETE', 'OWNER'),
    ).toMatchObject({
      ok: false,
      code: 'PAYMENT_REQUIRED',
    });
  });

  it('tabla completa: cada acción solo desde sus estados de origen', () => {
    for (const action of STAFF_ACTIONS) {
      const rule = ACTION_RULES[action];
      for (const status of ALL_STATUSES) {
        const facts: OrderFacts = {
          status,
          paymentStatus: 'PAID',
          fulfillment: rule.fulfillment ?? 'PICKUP',
        };
        const check = checkAction(facts, action, 'OWNER', 'OTHER');
        expect([action, status, check.ok]).toEqual([
          action,
          status,
          rule.from.includes(status),
        ]);
      }
    }
  });

  it('los estados finales no admiten ninguna acción', () => {
    for (const status of [
      'COMPLETED',
      'REJECTED',
      'CANCELLED',
      'EXPIRED',
    ] as const) {
      expect(availableActions(pickup(status, 'PAID'), 'OWNER')).toEqual([]);
      expect(availableActions(delivery(status, 'PAID'), 'OWNER')).toEqual([]);
    }
  });

  it('roles: OPERATOR opera pero no cancela; VIEWER no hace nada', () => {
    expect(
      checkAction(
        pickup('PENDING_ACCEPTANCE'),
        'REJECT',
        'OPERATOR',
        'TOO_BUSY',
      ).ok,
    ).toBe(true);
    expect(
      checkAction(pickup('ACCEPTED'), 'CANCEL', 'OPERATOR', 'OTHER'),
    ).toMatchObject({
      ok: false,
      code: 'ROLE_FORBIDDEN',
    });
    expect(checkAction(pickup('ACCEPTED'), 'CANCEL', 'ADMIN', 'OTHER').ok).toBe(
      true,
    );
    for (const action of STAFF_ACTIONS) {
      expect(
        checkAction(pickup('PENDING_ACCEPTANCE'), action, 'VIEWER', 'OTHER').ok,
      ).toBe(false);
    }
    expect(availableActions(pickup('PENDING_ACCEPTANCE'), 'VIEWER')).toEqual(
      [],
    );
  });

  it('rechazar y cancelar exigen motivo', () => {
    expect(
      checkAction(pickup('PENDING_ACCEPTANCE'), 'REJECT', 'OWNER'),
    ).toMatchObject({
      ok: false,
      code: 'REASON_REQUIRED',
    });
    expect(
      checkAction(pickup('PREPARING'), 'CANCEL', 'OWNER', null),
    ).toMatchObject({
      ok: false,
      code: 'REASON_REQUIRED',
    });
  });

  it('el estado de entrega solo existe para delivery', () => {
    expect(deliveryStatus(pickup('READY_FOR_PICKUP'))).toBeNull();
    expect(deliveryStatus(delivery('PREPARING'))).toBe('NOT_STARTED');
    expect(deliveryStatus(delivery('OUT_FOR_DELIVERY'))).toBe(
      'OUT_FOR_DELIVERY',
    );
    expect(deliveryStatus(delivery('COMPLETED', 'PAID'))).toBe('DELIVERED');
    expect(
      deliveryStatus({
        ...delivery('CANCELLED'),
        closeReason: 'DELIVERY_FAILED',
      }),
    ).toBe('FAILED');
  });
});

describe('pago: independiente de la operación', () => {
  it('cerrar un pedido cobrado pide devolución; sin cobro, queda anulado', () => {
    expect(closePayment('PAID')).toEqual({
      payment: 'REFUND_PENDING',
      refundRequired: true,
    });
    expect(closePayment('PENDING')).toEqual({
      payment: 'VOIDED',
      refundRequired: false,
    });
    expect(closePayment('FAILED')).toEqual({
      payment: 'VOIDED',
      refundRequired: false,
    });
    // En proceso: se espera al proveedor, no se anula.
    expect(closePayment('PROCESSING')).toEqual({
      payment: 'PROCESSING',
      refundRequired: false,
    });
  });

  it('solo vencen pedidos pendientes que no están cobrados ni en proceso de cobro (D3)', () => {
    expect(canExpire(pickup('PENDING_ACCEPTANCE', 'PENDING'))).toBe(true);
    expect(canExpire(delivery('PENDING_PAYMENT', 'FAILED'))).toBe(true);
    expect(canExpire(pickup('PENDING_ACCEPTANCE', 'PAID'))).toBe(false);
    expect(canExpire(delivery('PENDING_PAYMENT', 'PROCESSING'))).toBe(false);
    expect(canExpire(pickup('ACCEPTED', 'PENDING'))).toBe(false);
    expect(canExpire(pickup('PREPARING', 'PENDING'))).toBe(false);
  });

  it('cobro en efectivo: dueño y admin; operador solo con permiso explícito', () => {
    const order = {
      ...pickup('ACCEPTED'),
      paymentMethod: 'CASH_ON_PICKUP' as const,
    };
    expect(checkCashConfirmation(order, 'OWNER', false).ok).toBe(true);
    expect(checkCashConfirmation(order, 'ADMIN', false).ok).toBe(true);
    expect(checkCashConfirmation(order, 'OPERATOR', false)).toMatchObject({
      code: 'ROLE_FORBIDDEN',
    });
    expect(checkCashConfirmation(order, 'OPERATOR', true).ok).toBe(true);
    expect(checkCashConfirmation(order, 'VIEWER', true)).toMatchObject({
      code: 'ROLE_FORBIDDEN',
    });
  });

  it('cobro en efectivo: nunca dos veces, nunca en un pedido cerrado ni online', () => {
    const cash = 'CASH_ON_DELIVERY' as const;
    expect(
      checkCashConfirmation(
        { ...delivery('DELIVERED', 'PAID'), paymentMethod: cash },
        'OWNER',
        false,
      ),
    ).toMatchObject({ code: 'ALREADY_PAID' });
    expect(
      checkCashConfirmation(
        { ...delivery('CANCELLED', 'VOIDED'), paymentMethod: cash },
        'OWNER',
        false,
      ),
    ).toMatchObject({ code: 'NOT_CONFIRMABLE' });
    expect(
      checkCashConfirmation(
        { ...delivery('ACCEPTED', 'PENDING'), paymentMethod: 'MERCADO_PAGO' },
        'OWNER',
        false,
      ),
    ).toMatchObject({ code: 'NOT_CASH' });
  });
});

describe('stock', () => {
  it('suma la demanda por artículo y solo cuenta lo que controla stock', () => {
    const p = (id: string, trackStock: boolean, hasVariants = false) => ({
      id,
      hasVariants,
      trackStock,
    });
    const demand = stockDemand([
      {
        productId: 'A',
        variantId: null,
        quantity: 2,
        product: p('A', true),
        variant: null,
      },
      {
        productId: 'A',
        variantId: null,
        quantity: 3,
        product: p('A', true),
        variant: null,
      },
      {
        productId: 'B',
        variantId: null,
        quantity: 9,
        product: p('B', false),
        variant: null,
      },
      {
        productId: 'C',
        variantId: 'C1',
        quantity: 1,
        product: p('C', false, true),
        variant: { id: 'C1', trackStock: true },
      },
      {
        productId: 'C',
        variantId: 'C2',
        quantity: 4,
        product: p('C', true, true),
        variant: { id: 'C2', trackStock: false },
      },
    ]);
    expect(demand).toEqual([
      { key: 'p:A', productId: 'A', variantId: null, quantity: 5 },
      { key: 'v:C1', productId: 'C', variantId: 'C1', quantity: 1 },
    ]);
  });

  it('al cerrar: antes de preparar vuelve siempre; después, solo si el comercio lo pide', () => {
    expect(releasesStockOnClose('PENDING_ACCEPTANCE', false)).toBe(true);
    expect(releasesStockOnClose('ACCEPTED', false)).toBe(true);
    expect(releasesStockOnClose('PREPARING', false)).toBe(false);
    expect(releasesStockOnClose('PREPARING', true)).toBe(true);
    expect(releasesStockOnClose('OUT_FOR_DELIVERY', false)).toBe(false);
  });
});

describe('plazo de arrepentimiento (solo informa)', () => {
  it('10 días corridos y 5 hábiles (sin sábados ni domingos)', () => {
    const fri = new Date('2027-01-08T15:00:00Z');
    expect(withdrawalDeadline(fri, 10, 'CORRIDOS').toISOString()).toBe(
      '2027-01-18T23:59:59.999Z',
    );
    expect(withdrawalDeadline(fri, 5, 'HABILES').toISOString()).toBe(
      '2027-01-15T23:59:59.999Z',
    );
  });
});
