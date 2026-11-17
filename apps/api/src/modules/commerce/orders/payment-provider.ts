/**
 * C3.3/C3.5 — Proveedor de pago online (intercambiable; docs/commerce-c3-design.md §7).
 *
 * En C3 el único proveedor online es el SIMULADO, para probar estados,
 * pagos tardíos, duplicados, caídas y respuestas ambiguas sin dinero real:
 *  - solo con `COMMERCE_PAYMENTS_SIMULATED=1` (o inyectado en tests);
 *  - nunca con `NODE_ENV=production`: si alguien lo activa ahí, la API no
 *    arranca (falla al construir el módulo);
 *  - no expone ningún endpoint HTTP: los resultados entran por
 *    `OrderPaymentsService` (conciliación y avisos del proveedor), el mismo
 *    camino que va a usar Mercado Pago en C4.
 *
 * Sin proveedor (lo normal hoy), Mercado Pago se muestra "Próximamente" y
 * ningún pedido puede elegirlo.
 */

export const ONLINE_PAYMENT_PROVIDER = Symbol('ONLINE_PAYMENT_PROVIDER');

/** Estado de un pago según el PROVEEDOR (fuente de verdad, nunca el aviso). */
export interface ProviderPaymentState {
  status: 'APPROVED' | 'REJECTED' | 'IN_PROCESS' | 'UNKNOWN';
  amount: string;
  currency: string;
  /** Con qué pedido lo asoció el proveedor (external_reference). */
  externalReference: string | null;
}

/** El proveedor no respondió (caído, timeout, 5xx): se reintenta más tarde. */
export class ProviderUnavailableError extends Error {
  constructor() {
    super('PROVIDER_UNAVAILABLE');
    this.name = 'ProviderUnavailableError';
  }
}

export interface OnlinePaymentProvider {
  readonly key: 'SIMULATED' | 'MERCADOPAGO';
  /** Inicia el cobro. Idempotente por `idempotencyKey`. */
  createPayment(input: {
    orderId: string;
    amount: string;
    currency: string;
    idempotencyKey: string;
  }): Promise<{ providerPaymentId: string; redirectUrl: string | null }>;
  /** Consulta el estado real. */
  getPayment(providerPaymentId: string): Promise<ProviderPaymentState>;
}

export class SimulatedPaymentProvider implements OnlinePaymentProvider {
  readonly key = 'SIMULATED' as const;
  private readonly payments = new Map<string, ProviderPaymentState>();
  private readonly byKey = new Map<string, string>();
  private readonly outages = new Map<string, number>();
  private seq = 0;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    assertSimulatedAllowed(env);
  }

  createPayment(input: {
    orderId: string;
    amount: string;
    currency: string;
    idempotencyKey: string;
  }) {
    const existing = this.byKey.get(input.idempotencyKey);
    if (existing)
      return Promise.resolve({
        providerPaymentId: existing,
        redirectUrl: null,
      });
    const id = `sim-${Date.now().toString(36)}-${++this.seq}`;
    this.byKey.set(input.idempotencyKey, id);
    this.payments.set(id, {
      status: 'IN_PROCESS',
      amount: input.amount,
      currency: input.currency,
      externalReference: input.orderId,
    });
    return Promise.resolve({ providerPaymentId: id, redirectUrl: null });
  }

  getPayment(providerPaymentId: string): Promise<ProviderPaymentState> {
    const outage = this.outages.get(providerPaymentId) ?? 0;
    if (outage > 0) {
      this.outages.set(providerPaymentId, outage - 1);
      return Promise.reject(new ProviderUnavailableError());
    }
    const state = this.payments.get(providerPaymentId);
    // Un id que el proveedor no conoce: respuesta ambigua, nunca "aprobado".
    return Promise.resolve(
      state ?? {
        status: 'UNKNOWN',
        amount: '0.00',
        currency: 'UYU',
        externalReference: null,
      },
    );
  }

  // ── Controles para tests ──
  /** Cambia el estado que el proveedor informa (p. ej. aprobado tarde). */
  setState(providerPaymentId: string, patch: Partial<ProviderPaymentState>) {
    const current = this.payments.get(providerPaymentId) ?? {
      status: 'UNKNOWN' as const,
      amount: '0.00',
      currency: 'UYU',
      externalReference: null,
    };
    this.payments.set(providerPaymentId, { ...current, ...patch });
  }

  /** Las próximas `n` consultas de ese pago fallan como si el proveedor estuviera caído. */
  failNext(providerPaymentId: string, n: number) {
    this.outages.set(providerPaymentId, n);
  }
}

export function assertSimulatedAllowed(env: NodeJS.ProcessEnv) {
  if (env.NODE_ENV === 'production') {
    throw new Error(
      'El proveedor de pagos simulado no se puede usar en producción (COMMERCE_PAYMENTS_SIMULATED).',
    );
  }
}

export function onlinePaymentProviderFromEnv(
  env: NodeJS.ProcessEnv,
): OnlinePaymentProvider | null {
  if (env.COMMERCE_PAYMENTS_SIMULATED === '1') {
    return new SimulatedPaymentProvider(env);
  }
  return null;
}
