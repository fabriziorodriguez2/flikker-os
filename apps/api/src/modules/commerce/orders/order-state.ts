import type {
  CommerceFulfillment,
  CommerceOrderStatus,
  CommercePaymentMethod,
  CommercePaymentStatus,
  MembershipRole,
} from '@prisma/client';

/**
 * C3.3 — Máquinas de estado del pedido y del pago (docs/commerce-c3-design.md
 * §4.3–§4.4). Puro: sin base de datos. El servicio la consulta ANTES de
 * escribir y la escritura es condicional por estado de origen y versión,
 * así que dos personas (o un job) nunca aplican dos transiciones a la vez.
 *
 * Estado operativo y estado del pago son independientes (D1): aceptar,
 * preparar o entregar no cambia el pago; cobrar no cambia la operación.
 * Lo único que los une son las reglas de cierre (`closePayment`) y que
 * COMPLETED exige el pago.
 */

export type OrderStatus = CommerceOrderStatus;
export type PaymentStatus = CommercePaymentStatus;
export type Fulfillment = CommerceFulfillment;
export type Role = MembershipRole;

// ── Grupos de estados ─────────────────────────────────────────────────────

export const FINAL_STATUSES: readonly OrderStatus[] = [
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
  'EXPIRED',
];

/** Pedidos "abiertos" que ocupan capacidad del comercio (maxConcurrentOrders). */
export const ACTIVE_STATUSES: readonly OrderStatus[] = [
  'PENDING_PAYMENT',
  'PENDING_ACCEPTANCE',
  'ACCEPTED',
  'PREPARING',
  'READY_FOR_PICKUP',
  'READY_FOR_DELIVERY',
  'OUT_FOR_DELIVERY',
];

/** Esperan respuesta (pago o comercio): son los que pueden vencer. */
export const PENDING_STATUSES: readonly OrderStatus[] = [
  'PENDING_PAYMENT',
  'PENDING_ACCEPTANCE',
];

export const isFinal = (s: OrderStatus) => FINAL_STATUSES.includes(s);

export const CASH_METHODS: readonly CommercePaymentMethod[] = [
  'CASH_ON_PICKUP',
  'CASH_ON_DELIVERY',
];
export const isCash = (m: CommercePaymentMethod) => CASH_METHODS.includes(m);

// ── Acciones del comercio ─────────────────────────────────────────────────

export type StaffAction =
  | 'ACCEPT'
  | 'REJECT'
  | 'START_PREPARING'
  | 'MARK_READY'
  | 'MARK_READY_FOR_DELIVERY'
  | 'DISPATCH'
  | 'MARK_PICKED_UP'
  | 'MARK_DELIVERED'
  | 'COMPLETE'
  | 'CANCEL';

export const STAFF_ACTIONS: readonly StaffAction[] = [
  'ACCEPT',
  'REJECT',
  'START_PREPARING',
  'MARK_READY',
  'MARK_READY_FOR_DELIVERY',
  'DISPATCH',
  'MARK_PICKED_UP',
  'MARK_DELIVERED',
  'COMPLETE',
  'CANCEL',
];

const OPERATORS: readonly Role[] = ['OWNER', 'ADMIN', 'OPERATOR'];
const MANAGERS: readonly Role[] = ['OWNER', 'ADMIN'];

export interface ActionRule {
  from: readonly OrderStatus[];
  to: OrderStatus;
  /** Solo para esa modalidad (retiro y delivery tienen pasos distintos). */
  fulfillment?: Fulfillment;
  roles: readonly Role[];
  reasonRequired: boolean;
  /** COMPLETED exige el pago confirmado. */
  requiresPaid?: boolean;
  /** Evento de dominio (outbox) que produce. */
  event: string;
  label: string;
}

export const ACTION_RULES: Record<StaffAction, ActionRule> = {
  ACCEPT: {
    from: ['PENDING_ACCEPTANCE'],
    to: 'ACCEPTED',
    roles: OPERATORS,
    reasonRequired: false,
    event: 'order_accepted',
    label: 'Aceptar',
  },
  REJECT: {
    from: ['PENDING_ACCEPTANCE'],
    to: 'REJECTED',
    roles: OPERATORS,
    reasonRequired: true,
    event: 'order_rejected',
    label: 'Rechazar',
  },
  START_PREPARING: {
    from: ['ACCEPTED'],
    to: 'PREPARING',
    roles: OPERATORS,
    reasonRequired: false,
    event: 'order_preparing',
    label: 'Empezar a preparar',
  },
  MARK_READY: {
    from: ['ACCEPTED', 'PREPARING'],
    to: 'READY_FOR_PICKUP',
    fulfillment: 'PICKUP',
    roles: OPERATORS,
    reasonRequired: false,
    event: 'order_ready',
    label: 'Listo para retirar',
  },
  // C3.5 — Delivery: "listo para salir" es un paso propio (se puede saltear,
  // como "en preparación", para comercios simples).
  MARK_READY_FOR_DELIVERY: {
    from: ['ACCEPTED', 'PREPARING'],
    to: 'READY_FOR_DELIVERY',
    fulfillment: 'DELIVERY',
    roles: OPERATORS,
    reasonRequired: false,
    event: 'order_ready_for_delivery',
    label: 'Listo para salir',
  },
  DISPATCH: {
    from: ['ACCEPTED', 'PREPARING', 'READY_FOR_DELIVERY'],
    to: 'OUT_FOR_DELIVERY',
    fulfillment: 'DELIVERY',
    roles: OPERATORS,
    reasonRequired: false,
    event: 'order_out_for_delivery',
    label: 'Salió para entregar',
  },
  MARK_PICKED_UP: {
    from: ['READY_FOR_PICKUP'],
    to: 'PICKED_UP',
    fulfillment: 'PICKUP',
    roles: OPERATORS,
    reasonRequired: false,
    event: 'order_fulfilled',
    label: 'Lo retiró',
  },
  MARK_DELIVERED: {
    from: ['OUT_FOR_DELIVERY'],
    to: 'DELIVERED',
    fulfillment: 'DELIVERY',
    roles: OPERATORS,
    reasonRequired: false,
    event: 'order_fulfilled',
    label: 'Entregado',
  },
  COMPLETE: {
    from: ['PICKED_UP', 'DELIVERED'],
    to: 'COMPLETED',
    roles: OPERATORS,
    reasonRequired: false,
    requiresPaid: true,
    event: 'order_completed',
    label: 'Completar',
  },
  CANCEL: {
    from: [
      'ACCEPTED',
      'PREPARING',
      'READY_FOR_PICKUP',
      'READY_FOR_DELIVERY',
      'OUT_FOR_DELIVERY',
    ],
    to: 'CANCELLED',
    roles: MANAGERS,
    reasonRequired: true,
    event: 'order_cancelled',
    label: 'Cancelar pedido',
  },
};

/** Motivos de rechazo o cancelación: lista cerrada (texto libre aparte, opcional). */
export const CLOSE_REASONS = {
  OUT_OF_STOCK: 'No hay stock de algo del pedido',
  STORE_CLOSED: 'El local está cerrado o no llegamos',
  TOO_BUSY: 'Tenemos demasiados pedidos',
  ADDRESS_PROBLEM: 'Problema con la dirección de entrega',
  BUYER_REQUEST: 'Lo pidió el comprador',
  NOT_PICKED_UP: 'No lo vinieron a retirar',
  DELIVERY_FAILED: 'No se pudo entregar',
  OTHER: 'Otro motivo',
} as const;
export type CloseReason = keyof typeof CLOSE_REASONS;
export const CLOSE_REASON_CODES = Object.keys(CLOSE_REASONS) as CloseReason[];

export interface OrderFacts {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  fulfillment: Fulfillment;
}

export type ActionCheck =
  | { ok: true; rule: ActionRule }
  | {
      ok: false;
      code:
        | 'ROLE_FORBIDDEN'
        | 'INVALID_TRANSITION'
        | 'WRONG_FULFILLMENT'
        | 'PAYMENT_REQUIRED'
        | 'REASON_REQUIRED';
      message: string;
    };

/** ¿Puede este rol aplicar esta acción a este pedido, ahora? */
export function checkAction(
  order: OrderFacts,
  action: StaffAction,
  role: Role,
  reason?: string | null,
): ActionCheck {
  const rule = ACTION_RULES[action];
  if (!rule.roles.includes(role)) {
    return {
      ok: false,
      code: 'ROLE_FORBIDDEN',
      message: 'Tu rol no permite hacer esto con un pedido.',
    };
  }
  if (rule.fulfillment && rule.fulfillment !== order.fulfillment) {
    return {
      ok: false,
      code: 'WRONG_FULFILLMENT',
      message:
        rule.fulfillment === 'PICKUP'
          ? 'Esta acción es solo para pedidos con retiro.'
          : 'Esta acción es solo para pedidos con delivery.',
    };
  }
  if (!rule.from.includes(order.status)) {
    return {
      ok: false,
      code: 'INVALID_TRANSITION',
      message: `Este pedido está ${STATUS_LABELS[order.status].toLowerCase()}: no se puede "${rule.label.toLowerCase()}".`,
    };
  }
  if (rule.requiresPaid && order.paymentStatus !== 'PAID') {
    return {
      ok: false,
      code: 'PAYMENT_REQUIRED',
      message: 'Registrá el cobro antes de completar el pedido.',
    };
  }
  if (rule.reasonRequired && !reason) {
    return {
      ok: false,
      code: 'REASON_REQUIRED',
      message: 'Elegí un motivo.',
    };
  }
  return { ok: true, rule };
}

/** Acciones que la interfaz ofrece para este pedido y este rol. */
export function availableActions(order: OrderFacts, role: Role): StaffAction[] {
  return STAFF_ACTIONS.filter((a) => {
    const check = checkAction(order, a, role, 'x');
    return check.ok || (check.code === 'PAYMENT_REQUIRED' && a === 'COMPLETE');
  });
}

// ── Cobro en efectivo y devoluciones ─────────────────────────────────────

/** Estados donde se puede registrar el cobro en efectivo. */
export const CASH_CONFIRMABLE: readonly OrderStatus[] = [
  'PENDING_ACCEPTANCE',
  'ACCEPTED',
  'PREPARING',
  'READY_FOR_PICKUP',
  'READY_FOR_DELIVERY',
  'OUT_FOR_DELIVERY',
  'PICKED_UP',
  'DELIVERED',
];

export function canConfirmCash(role: Role, operatorsAllowed: boolean): boolean {
  return (
    role === 'OWNER' ||
    role === 'ADMIN' ||
    (role === 'OPERATOR' && operatorsAllowed)
  );
}

export type CashCheck =
  | { ok: true }
  | {
      ok: false;
      code: 'ROLE_FORBIDDEN' | 'NOT_CASH' | 'NOT_CONFIRMABLE' | 'ALREADY_PAID';
      message: string;
    };

export function checkCashConfirmation(
  order: OrderFacts & { paymentMethod: CommercePaymentMethod },
  role: Role,
  operatorsAllowed: boolean,
): CashCheck {
  if (!canConfirmCash(role, operatorsAllowed)) {
    return {
      ok: false,
      code: 'ROLE_FORBIDDEN',
      message: 'Solo el dueño o un administrador pueden registrar cobros.',
    };
  }
  if (!isCash(order.paymentMethod)) {
    return {
      ok: false,
      code: 'NOT_CASH',
      message: 'Este pedido no se paga en efectivo.',
    };
  }
  if (order.paymentStatus === 'PAID') {
    return {
      ok: false,
      code: 'ALREADY_PAID',
      message: 'El cobro ya está registrado.',
    };
  }
  if (
    !CASH_CONFIRMABLE.includes(order.status) ||
    order.paymentStatus !== 'PENDING'
  ) {
    return {
      ok: false,
      code: 'NOT_CONFIRMABLE',
      message: 'Este pedido ya no admite registrar un cobro.',
    };
  }
  return { ok: true };
}

/**
 * Qué le pasa al pago cuando el pedido se cierra sin entregarse (rechazo,
 * cancelación o vencimiento). Nunca simula una devolución: si hubo cobro,
 * queda REFUND_PENDING con la alerta.
 */
export function closePayment(payment: PaymentStatus): {
  payment: PaymentStatus;
  refundRequired: boolean;
} {
  switch (payment) {
    case 'PAID':
      return { payment: 'REFUND_PENDING', refundRequired: true };
    case 'PENDING':
    case 'FAILED':
      return { payment: 'VOIDED', refundRequired: false };
    // En proceso: se espera la respuesta del proveedor (un pago que llegue
    // después entra por conciliación, nunca revive el pedido).
    default:
      return { payment, refundRequired: false };
  }
}

/** Un pedido vence solo si espera respuesta y NO está cobrado ni en proceso de cobro (D3). */
export function canExpire(order: {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
}) {
  return (
    PENDING_STATUSES.includes(order.status) &&
    (order.paymentStatus === 'PENDING' || order.paymentStatus === 'FAILED')
  );
}

/**
 * Stock al cerrar: antes de aceptar se devuelve siempre; aceptado pero sin
 * empezar a preparar, también; después, solo si el comercio lo indica (una
 * comida preparada no vuelve al stock).
 */
export function releasesStockOnClose(
  from: OrderStatus,
  restockRequested: boolean,
): boolean {
  if (PENDING_STATUSES.includes(from) || from === 'ACCEPTED') return true;
  return restockRequested;
}

// ── Etiquetas ─────────────────────────────────────────────────────────────

export const STATUS_LABELS: Record<OrderStatus, string> = {
  PENDING_PAYMENT: 'Esperando el pago',
  PENDING_ACCEPTANCE: 'Nuevo',
  ACCEPTED: 'Aceptado',
  PREPARING: 'En preparación',
  READY_FOR_PICKUP: 'Listo para retirar',
  READY_FOR_DELIVERY: 'Listo para salir',
  OUT_FOR_DELIVERY: 'En camino',
  PICKED_UP: 'Retirado',
  DELIVERED: 'Entregado',
  COMPLETED: 'Completado',
  REJECTED: 'Rechazado',
  CANCELLED: 'Cancelado',
  EXPIRED: 'Vencido',
};

export const PAYMENT_LABELS: Record<PaymentStatus, string> = {
  PENDING: 'Pendiente de cobro',
  PROCESSING: 'Procesándose',
  PAID: 'Cobrado',
  FAILED: 'Pago fallido',
  REFUND_PENDING: 'Devolución pendiente',
  REFUNDED: 'Devuelto',
  VOIDED: 'Sin cobro',
};

/** Estado de la entrega a domicilio, derivado del estado del pedido (solo delivery). */
export function deliveryStatus(
  order: OrderFacts & { closeReason?: string | null },
):
  | 'NOT_STARTED'
  | 'READY'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'FAILED'
  | 'NOT_APPLICABLE'
  | null {
  if (order.fulfillment !== 'DELIVERY') return null;
  switch (order.status) {
    case 'READY_FOR_DELIVERY':
      return 'READY';
    case 'OUT_FOR_DELIVERY':
      return 'OUT_FOR_DELIVERY';
    case 'DELIVERED':
    case 'COMPLETED':
      return 'DELIVERED';
    case 'CANCELLED':
      return order.closeReason === 'DELIVERY_FAILED'
        ? 'FAILED'
        : 'NOT_APPLICABLE';
    case 'REJECTED':
    case 'EXPIRED':
      return 'NOT_APPLICABLE';
    default:
      return 'NOT_STARTED';
  }
}
