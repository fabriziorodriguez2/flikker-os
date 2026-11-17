import type { ProviderPaymentState } from '../orders/payment-provider';
import type { MpEnv } from './mp-config';

/**
 * C4.0 — Contrato del cobro online por la cuenta de cada comercio
 * (docs/commerce-c4-mercadopago.md §7). Independiente del mecanismo de
 * Checkout Pro: la misma interfaz la implementan
 *   - ORDERS_API      → POST/GET /v1/orders, /cancel, /refund (preferido);
 *   - PREFERENCES_API → /checkout/preferences + /v1/payments + refunds (alternativa
 *                       documentada para marketplace OAuth);
 *   - SIMULATED       → tests.
 * En C4.1 NO hay implementación real: no se crea ninguna orden ni preferencia.
 *
 * Reglas del contrato:
 *  - El monto y la moneda salen SIEMPRE del pedido en el backend
 *    (`buildCheckoutRequest`), nunca del comprador.
 *  - external_reference = id del pedido Flikker; idempotencia por intento.
 *  - Antes de aplicar cualquier estado al pedido se verifica contra el pedido y
 *    la cuenta (`verifyCheckoutState`) y se pasa por el conciliador de C3.5
 *    (`toProviderPaymentState` → OrderPaymentsService.applyProviderResult).
 */

/** Cuenta que cobra. `accessToken` solo existe en memoria del backend. */
export interface MerchantAccount {
  connectionId: string;
  mpUserId: string;
  environment: MpEnv;
  accessToken: string;
}

export interface CheckoutItem {
  title: string;
  quantity: number;
  /** Precio unitario final, string decimal con 2 cifras. */
  unitPrice: string;
}

export interface CheckoutRequest {
  orderId: string;
  /** = orderId. Lo que el proveedor devuelve para asociar el cobro. */
  externalReference: string;
  amount: string;
  currency: string;
  items: CheckoutItem[];
  /** El checkout no puede vivir más que el pedido (vence D3). */
  expiresAt: Date;
  /** X-Idempotency-Key: `mp:<orderId>:<attempt>`. */
  idempotencyKey: string;
  payerEmail: string | null;
  /** Vuelta del navegador (solo informativa: NO significa pago aprobado). */
  backUrls: { success: string; failure: string; pending: string };
  notificationUrl: string | null;
}

/** Estado normalizado de un checkout (Order o preferencia + pagos). */
export type CheckoutStatus =
  | 'CREATED'
  | 'PROCESSING'
  | 'ACTION_REQUIRED'
  | 'APPROVED'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED'
  | 'FAILED'
  | 'CANCELED'
  | 'CHARGED_BACK'
  | 'UNKNOWN';

export interface CheckoutState {
  checkoutId: string;
  status: CheckoutStatus;
  /** status_detail crudo del proveedor (para soporte). */
  statusDetail: string | null;
  amount: string;
  paidAmount: string;
  refundedAmount: string;
  currency: string;
  /** Vendedor dueño del cobro según el proveedor (collector / user_id). */
  sellerUserId: string | null;
  externalReference: string | null;
  liveMode: boolean | null;
  /** Ids de transacciones/pagos dentro del checkout (para devoluciones parciales). */
  paymentIds: string[];
}

export interface RefundRequest {
  checkoutId: string;
  /** null = devolución total (sin monto en el body, como pide Orders API). */
  amount: string | null;
  /** Requerido por Orders API en la parcial: transacción a devolver. */
  transactionId: string | null;
  idempotencyKey: string;
}

export type RefundStatus = 'PROCESSING' | 'APPROVED' | 'REJECTED' | 'UNKNOWN';

export interface RefundState {
  refundId: string;
  status: RefundStatus;
  amount: string;
  /** p. ej. INSUFFICIENT_BALANCE, REFUND_WINDOW_EXPIRED. */
  failureCode: string | null;
}

export type GatewayErrorCode =
  | 'PROVIDER_UNAVAILABLE'
  | 'UNAUTHORIZED'
  | 'IDEMPOTENCY_CONFLICT'
  | 'INSUFFICIENT_BALANCE'
  | 'NOT_REFUNDABLE'
  | 'NOT_CANCELABLE'
  | 'INVALID_REQUEST';

export class CheckoutGatewayError extends Error {
  constructor(readonly code: GatewayErrorCode) {
    super(`CHECKOUT_${code}`);
    this.name = 'CheckoutGatewayError';
  }
}

export interface CheckoutGateway {
  readonly mechanism: 'ORDERS_API' | 'PREFERENCES_API' | 'SIMULATED';
  create(
    account: MerchantAccount,
    request: CheckoutRequest,
  ): Promise<{ checkoutId: string; redirectUrl: string }>;
  get(account: MerchantAccount, checkoutId: string): Promise<CheckoutState>;
  /** Solo checkouts sin pago aprobado. */
  cancel(account: MerchantAccount, checkoutId: string): Promise<CheckoutState>;
  refund(
    account: MerchantAccount,
    request: RefundRequest,
  ): Promise<RefundState>;
  getRefund(
    account: MerchantAccount,
    checkoutId: string,
    refundId: string,
  ): Promise<RefundState>;
}

export const CHECKOUT_GATEWAY = Symbol('CHECKOUT_GATEWAY');

// ── Reglas puras ───────────────────────────────────────────────────────

export interface OrderForCheckout {
  id: string;
  status: string;
  paymentMethod: string | null;
  total: { toFixed(digits: number): string };
  currency: string;
  expiresAt: Date | null;
  test: boolean;
  items: {
    productName: string;
    quantity: number;
    lineTotal: { toFixed(d: number): string };
  }[];
}

export type CheckoutRefusal =
  | 'ORDER_NOT_AWAITING_PAYMENT'
  | 'ORDER_EXPIRED'
  | 'NOT_MERCADO_PAGO'
  | 'TEST_ORDER'
  | 'EMPTY_ORDER'
  | 'ITEMS_TOTAL_MISMATCH';

/**
 * Arma el pedido de cobro desde el pedido guardado. Nunca recibe montos del
 * comprador. Un pedido vencido, cancelado o ya pagado no se puede cobrar.
 */
export function buildCheckoutRequest(
  order: OrderForCheckout,
  opts: {
    attempt: number;
    now: Date;
    backUrlBase: string;
    notificationUrl: string | null;
    payerEmail: string | null;
  },
):
  | { ok: true; request: CheckoutRequest }
  | { ok: false; reason: CheckoutRefusal } {
  if (order.paymentMethod !== 'MERCADO_PAGO')
    return { ok: false, reason: 'NOT_MERCADO_PAGO' };
  if (order.test) return { ok: false, reason: 'TEST_ORDER' };
  if (order.status !== 'PENDING_PAYMENT')
    return { ok: false, reason: 'ORDER_NOT_AWAITING_PAYMENT' };
  if (!order.expiresAt || order.expiresAt <= opts.now)
    return { ok: false, reason: 'ORDER_EXPIRED' };
  if (!order.items.length) return { ok: false, reason: 'EMPTY_ORDER' };

  // Orders API exige total_amount = Σ(unit_price × quantity). Se manda una
  // línea por ítem con su total; si no cierra (envío, descuentos), una sola
  // línea con el total del pedido. El monto cobrado es siempre `order.total`.
  const amount = order.total.toFixed(2);
  const lines: CheckoutItem[] = order.items.map((i) => ({
    title: i.quantity > 1 ? `${i.productName} ×${i.quantity}` : i.productName,
    quantity: 1,
    unitPrice: i.lineTotal.toFixed(2),
  }));
  const sumCents = lines.reduce(
    (n, l) => n + Math.round(Number(l.unitPrice) * 100),
    0,
  );
  const items =
    sumCents === Math.round(Number(amount) * 100)
      ? lines
      : [{ title: `Pedido`, quantity: 1, unitPrice: amount }];

  const base = opts.backUrlBase.replace(/\/$/, '');
  return {
    ok: true,
    request: {
      orderId: order.id,
      externalReference: order.id,
      amount,
      currency: order.currency,
      items,
      expiresAt: order.expiresAt,
      idempotencyKey: `mp:${order.id}:${opts.attempt}`,
      payerEmail: opts.payerEmail,
      backUrls: {
        success: `${base}?pago=ok`,
        failure: `${base}?pago=error`,
        pending: `${base}?pago=pendiente`,
      },
      notificationUrl: opts.notificationUrl,
    },
  };
}

export type CheckoutMismatch =
  | 'REFERENCE_MISMATCH'
  | 'SELLER_MISMATCH'
  | 'ENVIRONMENT_MISMATCH'
  | 'CURRENCY_MISMATCH'
  | 'AMOUNT_MISMATCH';

/**
 * Antes de tocar un pedido: el recurso consultado al proveedor tiene que ser
 * de ESTE pedido, de ESTA cuenta, de ESTE entorno, con la moneda y el monto
 * del pedido. Cualquier diferencia = revisión, nunca "pagado".
 */
export function verifyCheckoutState(
  state: CheckoutState,
  expected: {
    orderId: string;
    amount: string;
    currency: string;
    account: Pick<MerchantAccount, 'mpUserId' | 'environment'>;
  },
): CheckoutMismatch[] {
  const out: CheckoutMismatch[] = [];
  if (state.externalReference !== expected.orderId)
    out.push('REFERENCE_MISMATCH');
  if (state.sellerUserId !== expected.account.mpUserId)
    out.push('SELLER_MISMATCH');
  if (
    state.liveMode !== null &&
    state.liveMode !== (expected.account.environment === 'PRODUCTION')
  ) {
    out.push('ENVIRONMENT_MISMATCH');
  }
  if (state.currency !== expected.currency) out.push('CURRENCY_MISMATCH');
  const relevant =
    state.status === 'APPROVED' || state.status === 'PARTIALLY_REFUNDED'
      ? state.paidAmount
      : state.amount;
  if (
    Math.round(Number(relevant) * 100) !==
    Math.round(Number(expected.amount) * 100)
  )
    out.push('AMOUNT_MISMATCH');
  return out;
}

/**
 * Traduce al estado que ya entiende el conciliador de C3.5. Devoluciones y
 * contracargos NO se traducen a "aprobado": van por el flujo de devoluciones
 * (C4.4) y quedan como UNKNOWN para el conciliador (no avanza nada).
 */
export function toProviderPaymentState(
  state: CheckoutState,
): ProviderPaymentState {
  const status: ProviderPaymentState['status'] =
    state.status === 'APPROVED'
      ? 'APPROVED'
      : state.status === 'FAILED' || state.status === 'CANCELED'
        ? 'REJECTED'
        : state.status === 'CREATED' ||
            state.status === 'PROCESSING' ||
            state.status === 'ACTION_REQUIRED'
          ? 'IN_PROCESS'
          : 'UNKNOWN';
  return {
    status,
    amount: state.status === 'APPROVED' ? state.paidAmount : state.amount,
    currency: state.currency,
    externalReference: state.externalReference,
  };
}

/**
 * Mapeo de Orders API (status/status_detail, docs oficiales "Estados de la
 * order") al estado normalizado. Pendiente de confirmar con cuentas de prueba
 * (contracargos no figuran en esa tabla).
 */
export function mapOrdersApiStatus(
  status: string,
  detail: string | null,
): CheckoutStatus {
  switch (status) {
    case 'created':
      return 'CREATED';
    case 'processing':
      return 'PROCESSING';
    case 'action_required':
      return 'ACTION_REQUIRED';
    case 'processed':
      return detail === 'partially_refunded'
        ? 'PARTIALLY_REFUNDED'
        : detail === 'accredited'
          ? 'APPROVED'
          : 'UNKNOWN';
    case 'refunded':
      return 'REFUNDED';
    case 'failed':
      return 'FAILED';
    case 'canceled':
    case 'cancelled':
      return 'CANCELED';
    case 'charged_back':
      return 'CHARGED_BACK';
    default:
      return 'UNKNOWN';
  }
}
