/** C5.5 — Contrato y textos de "Mis compras". Puro: lo usan lista, detalle y tests. */

export type StampKind = "EFFECTIVE" | "COVERED_BY_VISIT" | "SAME_DAY_PURCHASE" | "NO_CARD" | "PENDING" | "NOT_ELIGIBLE" | "REVERSED";
export interface PurchaseStamp {
  kind: StampKind;
  reason: string | null;
  needsReview: boolean;
}
export interface PurchaseSummary {
  ref: string;
  number: number;
  placedAt: string;
  merchant: { businessId: string; name: string; storeUrl: string | null };
  status: { title: string; phase: "IN_PROGRESS" | "DONE" | "CLOSED" };
  payment: { status: string; title: string; detail: string; amount: string };
  fulfillment: "PICKUP" | "DELIVERY";
  total: string;
  currency: string;
  stamp: PurchaseStamp;
}
export interface PurchasesPage {
  items: PurchaseSummary[];
  logos: Record<string, string>;
  nextCursor: string | null;
}
export interface Merchant {
  businessId: string;
  name: string;
  purchases: number;
}
export interface PurchaseDetail extends PurchaseSummary {
  logoUrl: string | null;
  statusDetail: string;
  completedAt: string | null;
  items: { name: string; variant: string | null; options: string[]; unitPrice: string; quantity: number; total: string }[];
  totals: { subtotal: string; discount: string; deliveryFee: string; total: string };
  pickupAddress: string | null;
  refund: { status: "PENDING" | "DONE" | "PARTIAL"; amount: string; at: string | null } | null;
  claim: { receipt: string; linkedAt: string } | null;
  tracking: { available: true; readOnly: boolean } | { available: false; reason: string };
}

export type Tone = "good" | "wait" | "off" | "warn";

const NOT_ELIGIBLE: Record<string, string> = {
  BELOW_MINIMUM: "No llega al monto mínimo del comercio.",
  ONLINE_STAMPS_DISABLED: "El comercio no da sellos por compras online.",
  PASS_INACTIVE: "El comercio no tenía tarjeta de sellos activa.",
  REFUNDED_BEFORE_CREDIT: "Se devolvió el dinero.",
  CLAIM_WINDOW_EXPIRED: "Se sumó a Mi Flikker después del plazo.",
  ORDER_CLOSED: "El pedido no se concretó.",
};
const PENDING: Record<string, string> = {
  NOT_PAID: "Se decide cuando se pague.",
  REFUND_PENDING: "Hay una devolución en curso.",
  NOT_EVALUATED: "Lo estamos revisando.",
  GUEST_ORDER: "Lo estamos revisando.",
};

/** Qué pasó con el sello. "Sumó un sello" SOLO si la tarjeta avanzó de verdad. */
export function stampLabel(s: PurchaseStamp): { title: string; detail: string | null; tone: Tone } {
  if (s.needsReview) return { title: "Sello en revisión", detail: "El comercio tiene que revisar esta compra.", tone: "warn" };
  switch (s.kind) {
    case "EFFECTIVE":
      return { title: "Sumó un sello", detail: "Se agregó a tu tarjeta.", tone: "good" };
    case "COVERED_BY_VISIT":
      return { title: "Sello del día por tu visita", detail: "Ese día ya sumaste con tu visita al local: es un sello por día.", tone: "off" };
    case "SAME_DAY_PURCHASE":
      return { title: "Sello del día por otra compra", detail: "Ese día ya sumaste con otra compra: es un sello por día.", tone: "off" };
    case "NO_CARD":
      return { title: "Sin tarjeta en curso", detail: "Cumplía las condiciones, pero no había una tarjeta a la que sumarlo.", tone: "off" };
    case "PENDING":
      return { title: "Sello pendiente", detail: PENDING[s.reason ?? ""] ?? "Se decide cuando el pedido se complete y se pague.", tone: "wait" };
    case "REVERSED":
      return { title: "Sello revertido", detail: s.reason === "PARTIAL_REFUND_BELOW_MINIMUM" ? "Con la devolución parcial ya no llega al mínimo." : "Se devolvió el dinero de la compra.", tone: "warn" };
    default:
      return { title: "No suma sello", detail: NOT_ELIGIBLE[s.reason ?? ""] ?? null, tone: "off" };
  }
}

export function trackingText(reason: string): string {
  switch (reason) {
    case "EXPIRED":
      return "El enlace de seguimiento ya venció. Tu compra queda guardada acá.";
    case "REVOKED":
    case "NO_LINK":
      return "Esta compra no tiene un enlace de seguimiento vigente.";
    case "STORE_UNAVAILABLE":
      return "La tienda no está disponible para ver el seguimiento.";
    case "NOT_CONFIGURED":
      return "El seguimiento no está disponible en este momento.";
    default:
      return "No pudimos abrir el seguimiento. Probá de nuevo.";
  }
}

export function money(amount: string, currency: string): string {
  const n = Number(amount);
  const text = new Intl.NumberFormat("es-UY", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }).format(n);
  return `${currency === "UYU" ? "$" : currency} ${text}`;
}

export function day(iso: string): string {
  return new Intl.DateTimeFormat("es-UY", { day: "numeric", month: "short", year: "numeric", timeZone: "America/Montevideo" }).format(new Date(iso));
}

/** "Pagado", "A pagar", "Devuelto"… junto al total. */
export function totalLabel(p: PurchaseSummary): string {
  if (p.payment.status === "PAID") return "Total pagado";
  if (p.payment.status === "PENDING" || p.payment.status === "PROCESSING") return p.status.phase === "CLOSED" ? "Total" : "Total a pagar";
  return "Total";
}
