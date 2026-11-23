import type { CheckoutQuote, PaymentMethodCode } from "../contract";

/**
 * C3.3 — Confirmar el pedido desde el navegador.
 *
 * - Una clave de idempotencia por intento: la misma mientras el contenido no
 *   cambie (un doble clic o un reintento tras perder la conexión devuelven el
 *   MISMO pedido), una nueva si el comprador cambia algo. Vive solo en
 *   memoria, como el resto del checkout.
 * - Se manda lo elegido y la huella de la cotización que la persona vio;
 *   nunca un importe. Si el servidor dice que algo cambió, se vuelve a
 *   cotizar y la persona acepta el total nuevo antes de reintentar.
 */

export function newIdempotencyKey(): string {
  const c: Partial<Crypto> = globalThis.crypto ?? {};
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  c.getRandomValues?.(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") + Date.now().toString(36);
}

export interface PlaceFailure {
  code: string;
  message: string;
  /** Hay que volver a cotizar: el total o la disponibilidad cambiaron. */
  requote: boolean;
  /** Reintentar con la misma clave es seguro (nunca duplica). */
  retryable: boolean;
}

const REQUOTE_CODES = new Set([
  "PRICE_CHANGED",
  "OUT_OF_STOCK",
  "ORDERS_PAUSED",
  "STORE_CLOSED",
  "CAPACITY_FULL",
  "NOT_COVERED",
  "MODE_DISABLED",
  "CART_INVALID",
  "CHECKOUT_BLOCKED",
]);

export function placeFailure(status: number, body: { code?: string; message?: string | string[] } | null): PlaceFailure {
  const code = body?.code ?? (status === 404 ? "NOT_FOUND" : status === 429 ? "RATE_LIMITED" : status >= 500 ? "SERVER" : "INVALID");
  const serverMessage = typeof body?.message === "string" ? body.message : null;
  if (code === "PRICE_CHANGED") {
    return {
      code,
      requote: true,
      retryable: false,
      message: "El total cambió mientras confirmabas. Revisá el total nuevo y confirmá otra vez.",
    };
  }
  if (code === "OUT_OF_STOCK") {
    return { code, requote: true, retryable: false, message: "Se agotó algo de tu pedido mientras confirmabas. Revisá el carrito." };
  }
  if (code === "CAPACITY_FULL") {
    return { code, requote: true, retryable: false, message: "El comercio tiene muchos pedidos ahora. Probá en unos minutos." };
  }
  if (REQUOTE_CODES.has(code)) {
    return { code, requote: true, retryable: false, message: serverMessage ?? "Algo cambió en la tienda. Revisá tu pedido." };
  }
  if (code === "IDEMPOTENCY_KEY_REUSED") {
    return { code, requote: true, retryable: false, message: "Revisá tu pedido y confirmá otra vez." };
  }
  if (code === "BUYER_SESSION_INVALID") {
    // C5.2 — Nunca se coloca como invitado en silencio: el comprador decide.
    return { code, requote: false, retryable: false, message: "Tu sesión en esta tienda venció. Ingresá de nuevo o seguí como invitado." };
  }
  if (code === "TOO_MANY_PENDING") {
    return { code, requote: false, retryable: false, message: serverMessage ?? "Ya tenés pedidos esperando respuesta en esta tienda." };
  }
  if (status === 404) return { code, requote: false, retryable: false, message: "Esta tienda no está disponible ahora." };
  if (status === 429) return { code, requote: false, retryable: true, message: "Demasiados intentos. Esperá un momento y probá de nuevo." };
  if (status >= 500) {
    return { code, requote: false, retryable: true, message: "No pudimos confirmar el pedido. Probá de nuevo: si ya se había creado, no se duplica." };
  }
  return { code, requote: true, retryable: false, message: serverMessage ?? "No pudimos confirmar el pedido. Revisá los datos." };
}

export const CONNECTION_LOST: PlaceFailure = {
  code: "CONNECTION",
  requote: false,
  retryable: true,
  message: "Se cortó la conexión. Probá de nuevo: si el pedido ya se había creado, no se duplica.",
};

/** ¿Se puede tocar "Confirmar"? Solo con todo validado y el total aceptado. */
export function canConfirm(opts: {
  quote: CheckoutQuote;
  fresh: boolean;
  priceUps: boolean;
  totalChangedUnseen: boolean;
  placing: boolean;
}): boolean {
  const { quote } = opts;
  return quote.canPlaceOrder && quote.ready && opts.fresh && !opts.priceUps && !opts.totalChangedUnseen && !opts.placing;
}

const METHOD_LABELS: Record<PaymentMethodCode, string> = {
  CASH_ON_PICKUP: "Efectivo al retirar",
  CASH_ON_DELIVERY: "Efectivo al recibir",
  MERCADO_PAGO: "Mercado Pago",
};
export const paymentLabel = (code: PaymentMethodCode) => METHOD_LABELS[code] ?? code;
