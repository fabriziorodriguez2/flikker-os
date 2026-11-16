/**
 * C3.3 — Proveedor de pago online (intercambiable; docs/commerce-c3-design.md §7).
 *
 * En C3.3 el único proveedor online es el SIMULADO, para probar estados,
 * pagos tardíos, duplicados y concurrencia sin dinero real:
 *  - solo con `COMMERCE_PAYMENTS_SIMULATED=1`;
 *  - nunca con `NODE_ENV=production`: si alguien lo activa ahí, la API no
 *    arranca (falla al construir el módulo);
 *  - no expone ningún endpoint HTTP: los resultados entran por
 *    `OrderPaymentsService.applyProviderResult`, el mismo camino que van a
 *    usar los webhooks verificados de Mercado Pago en C4.
 *
 * Sin proveedor (lo normal hoy), Mercado Pago se muestra "Próximamente" y
 * ningún pedido puede elegirlo.
 */

export const ONLINE_PAYMENT_PROVIDER = Symbol('ONLINE_PAYMENT_PROVIDER');

export interface OnlinePaymentProvider {
  readonly key: 'SIMULATED' | 'MERCADOPAGO';
}

export class SimulatedPaymentProvider implements OnlinePaymentProvider {
  readonly key = 'SIMULATED' as const;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    assertSimulatedAllowed(env);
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
