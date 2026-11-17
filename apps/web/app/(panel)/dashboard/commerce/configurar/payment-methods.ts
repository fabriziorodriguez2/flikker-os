import type { CommerceStoreFields } from "../commerce-view";

/**
 * C3.2 — Medios de pago por modalidad (decisión D1). Espejo de la lista
 * cerrada de la API: el efectivo es de una sola modalidad y Mercado Pago se
 * puede dejar elegido, pero no opera hasta conectarlo (C4).
 */
export type PaymentMethodCode = "CASH_ON_PICKUP" | "CASH_ON_DELIVERY" | "MERCADO_PAGO";
export interface PaymentMethodsConfig {
  pickup: PaymentMethodCode[];
  delivery: PaymentMethodCode[];
}

export const METHODS_BY_MODE: Record<keyof PaymentMethodsConfig, { code: PaymentMethodCode; title: string; text: string; pending?: boolean }[]> = {
  pickup: [
    { code: "CASH_ON_PICKUP", title: "Efectivo al retirar", text: "El cliente paga en el local cuando retira." },
    { code: "MERCADO_PAGO", title: "Mercado Pago", text: "Se vincula en Commerce → Pagos. Hasta que se habiliten los cobros online, tus clientes lo ven como “próximamente”.", pending: true },
  ],
  delivery: [
    { code: "CASH_ON_DELIVERY", title: "Efectivo al recibir", text: "El cliente paga cuando le llega el pedido." },
    { code: "MERCADO_PAGO", title: "Mercado Pago", text: "Se vincula en Commerce → Pagos. Hasta que se habiliten los cobros online, tus clientes lo ven como “próximamente”.", pending: true },
  ],
};

/**
 * Lo guardado o, si todavía no configuró por modalidad, una sugerencia a
 * partir de la intención de C1 (que nunca se usa como configuración real).
 */
export function initialMethods(store: CommerceStoreFields | null): { value: PaymentMethodsConfig; saved: boolean } {
  if (store?.paymentMethods) return { value: store.paymentMethods, saved: true };
  const intent = store?.paymentIntent ?? {};
  const pickup: PaymentMethodCode[] = [];
  const delivery: PaymentMethodCode[] = [];
  if (intent.cash) {
    pickup.push("CASH_ON_PICKUP");
    delivery.push("CASH_ON_DELIVERY");
  }
  if (intent.mercadoPago) {
    pickup.push("MERCADO_PAGO");
    delivery.push("MERCADO_PAGO");
  }
  return { value: { pickup, delivery }, saved: false };
}

export function toggleMethod(config: PaymentMethodsConfig, mode: keyof PaymentMethodsConfig, code: PaymentMethodCode): PaymentMethodsConfig {
  const list = config[mode];
  const next = list.includes(code) ? list.filter((c) => c !== code) : [...list, code];
  // Orden estable (el mismo que ve el comprador).
  const order = METHODS_BY_MODE[mode].map((m) => m.code);
  return { ...config, [mode]: order.filter((c) => next.includes(c)) };
}

/** Modalidades habilitadas sin ningún medio que el cliente pueda usar hoy. */
export function modesWithoutUsableMethod(config: PaymentMethodsConfig, store: Pick<CommerceStoreFields, "pickupEnabled" | "deliveryEnabled">): string[] {
  const usable = (list: PaymentMethodCode[]) => list.some((c) => c !== "MERCADO_PAGO");
  const out: string[] = [];
  if (store.pickupEnabled && !usable(config.pickup)) out.push("retiro");
  if (store.deliveryEnabled && !usable(config.delivery)) out.push("delivery");
  return out;
}
