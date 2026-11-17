/**
 * C3.3 — Commerce → Pedidos: tipos de la API y reglas de presentación
 * (puras, para poder probarlas). El backend decide qué se puede hacer;
 * acá solo se muestra lo que la API devuelve.
 */

export type OrderStatus =
  | "PENDING_PAYMENT"
  | "PENDING_ACCEPTANCE"
  | "ACCEPTED"
  | "PREPARING"
  | "READY_FOR_PICKUP"
  | "READY_FOR_DELIVERY"
  | "OUT_FOR_DELIVERY"
  | "PICKED_UP"
  | "DELIVERED"
  | "COMPLETED"
  | "REJECTED"
  | "CANCELLED"
  | "EXPIRED";

export type PaymentStatus = "PENDING" | "PROCESSING" | "PAID" | "FAILED" | "REFUND_PENDING" | "REFUNDED" | "VOIDED";

export type StaffAction =
  | "ACCEPT"
  | "REJECT"
  | "START_PREPARING"
  | "MARK_READY"
  | "MARK_READY_FOR_DELIVERY"
  | "DISPATCH"
  | "MARK_PICKED_UP"
  | "MARK_DELIVERED"
  | "COMPLETE"
  | "CANCEL";

export type OrderView = "new" | "active" | "ready" | "history";

export interface OrderSummary {
  id: string;
  number: number;
  test: boolean;
  status: OrderStatus;
  statusLabel: string;
  paymentStatus: PaymentStatus;
  paymentLabel: string;
  paymentMethod: string;
  fulfillment: "PICKUP" | "DELIVERY";
  buyerName: string;
  neighborhood: string | null;
  itemCount: number;
  total: string;
  currency: string;
  placedAt: string;
  expiresAt: string | null;
  estimatedReadyAt: string | null;
  late: boolean;
  needsAttention: string | null;
  version: number;
  primaryAction: StaffAction | null;
}

export interface OrderSettings {
  acceptanceTimeoutMinutes: number;
  attentionAlertMinutes: number;
  operatorsCanConfirmCash: boolean;
  maxConcurrentOrders: number | null;
  pause: { paused: boolean; until: string | null; reason: string | null };
}

export interface OrdersList {
  orders: OrderSummary[];
  nextCursor: string | null;
  counts: { new: number; active: number; ready: number; attention: number };
  settings: OrderSettings;
  serverTime: string;
}

export interface OrderAction {
  action: StaffAction;
  label: string;
  reasonRequired: boolean;
  enabled: boolean;
  asksRestock: boolean;
}

export interface OrderRequest {
  id: string;
  type: "CANCELLATION" | "RETURN" | "WITHDRAWAL";
  status: "OPEN" | "ACCEPTED" | "DECLINED" | "WITHDRAWN_BY_BUYER";
  receiptNumber: string;
  buyerMessage: string | null;
  outOfTerm: boolean;
  storeResponse: string | null;
  legalBasis: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
  canDecide: boolean;
}

export interface OrderEvent {
  id: string;
  type: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus | null;
  paymentFrom: PaymentStatus | null;
  paymentTo: PaymentStatus | null;
  actorType: "BUYER" | "STAFF" | "SYSTEM" | "PROVIDER";
  actorName: string | null;
  reason: string | null;
  createdAt: string;
}

export interface DeliveryAddress {
  text: string;
  apartment: string | null;
  instructions: string | null;
  lat: number;
  lng: number;
  neighborhood: { id: string; name: string } | null;
  zone: { id: string; name: string; fee: string | null; etaMinMinutes: number | null; etaMaxMinutes: number | null; freeShippingApplied: boolean } | null;
}

export interface OrderDetail {
  id: string;
  number: number;
  test: boolean;
  version: number;
  status: OrderStatus;
  statusLabel: string;
  fulfillment: "PICKUP" | "DELIVERY";
  deliveryStatus: "NOT_STARTED" | "READY" | "OUT_FOR_DELIVERY" | "DELIVERED" | "FAILED" | "NOT_APPLICABLE" | null;
  needsAttention: string | null;
  late: boolean;
  buyer: { name: string; phone: string; email: string | null; masked: boolean; guest: boolean };
  deliveryAddress: DeliveryAddress | null;
  notes: string | null;
  items: {
    id: string;
    productName: string;
    variantName: string | null;
    sku: string | null;
    options: { groupName: string; name: string; priceDelta: string }[];
    unitPrice: string;
    quantity: number;
    lineTotal: string;
  }[];
  totals: { subtotal: string; deliveryFee: string; discount: string; total: string; currency: string };
  payment: {
    status: PaymentStatus;
    label: string;
    method: string;
    cash: boolean;
    paidAt: string | null;
    confirmedBy: string | null;
    refundedAt: string | null;
    refundedBy: string | null;
    canConfirmCash: boolean;
    cashBlockedReason: string | null;
    canMarkRefunded: boolean;
  };
  stock: { reservedUnits: number; consumedUnits: number; releasedUnits: number };
  times: Record<string, string | null>;
  close: { reason: string; label: string; note: string | null; by: string | null } | null;
  actions: OrderAction[];
  requests: OrderRequest[];
  events: OrderEvent[];
}

// ── Presentación ──────────────────────────────────────────────────────────

export const VIEWS: { key: OrderView; label: string }[] = [
  { key: "new", label: "Nuevos" },
  { key: "active", label: "En curso" },
  { key: "ready", label: "Listos y en camino" },
  { key: "history", label: "Historial" },
];

export const CLOSE_REASONS: { code: string; label: string; for: ("REJECT" | "CANCEL")[] }[] = [
  { code: "OUT_OF_STOCK", label: "No hay stock de algo del pedido", for: ["REJECT", "CANCEL"] },
  { code: "STORE_CLOSED", label: "El local está cerrado o no llegamos", for: ["REJECT", "CANCEL"] },
  { code: "TOO_BUSY", label: "Tenemos demasiados pedidos", for: ["REJECT"] },
  { code: "ADDRESS_PROBLEM", label: "Problema con la dirección de entrega", for: ["REJECT", "CANCEL"] },
  { code: "BUYER_REQUEST", label: "Lo pidió el comprador", for: ["REJECT", "CANCEL"] },
  { code: "NOT_PICKED_UP", label: "No lo vinieron a retirar", for: ["CANCEL"] },
  { code: "DELIVERY_FAILED", label: "No se pudo entregar", for: ["CANCEL"] },
  { code: "OTHER", label: "Otro motivo", for: ["REJECT", "CANCEL"] },
];

export const DECLINE_REASONS: { code: string; label: string }[] = [
  { code: "OUTSIDE_TERM", label: "Fuera del plazo legal" },
  { code: "LEGAL_EXCEPTION", label: "El producto está exceptuado por la ley" },
  { code: "ALREADY_DELIVERED_CONSUMED", label: "El producto ya se entregó o consumió" },
  { code: "OTHER", label: "Otro motivo" },
];

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH_ON_PICKUP: "Efectivo al retirar",
  CASH_ON_DELIVERY: "Efectivo al recibir",
  MERCADO_PAGO: "Mercado Pago",
};

export const ATTENTION_LABELS: Record<string, string> = {
  REFUND_REQUIRED: "Requiere devolución",
  PAID_AFTER_CLOSE: "Pago recibido después de cerrar",
  AMOUNT_MISMATCH: "El monto cobrado no coincide",
  PAID_UNANSWERED: "Cobrado y sin responder",
  DUPLICATE_PAYMENT: "Pago duplicado",
  UNEXPECTED_PAYMENT: "Pago que no correspondía",
  PAYMENT_UNKNOWN: "El pago no se pudo confirmar",
  PAYMENT_STUCK: "El pago sigue sin resolverse",
};

export const ATTENTION_HELP: Record<string, string> = {
  REFUND_REQUIRED: "Este pedido se cobró y se cerró sin entregarse. Hacé la devolución por fuera de Flikker y registrala acá.",
  PAID_AFTER_CLOSE: "Llegó un pago después de que el pedido venció o se canceló. El pedido no se reabre: hay que devolver el dinero.",
  AMOUNT_MISMATCH: "El monto pagado no coincide con el total. El pedido no avanzó: revisalo antes de seguir.",
  PAID_UNANSWERED: "Este pedido ya está cobrado y nadie lo respondió. No vence solo: aceptalo o rechazalo (y devolvé el dinero).",
  DUPLICATE_PAYMENT: "Se recibió más de un pago para este pedido. Hay que devolver el que sobra.",
  UNEXPECTED_PAYMENT: "Llegó un pago online para un pedido que no lo esperaba. Revisalo y devolvelo si corresponde.",
  PAYMENT_UNKNOWN:
    "El proveedor de pagos no confirma este pago (respuesta ambigua). El pedido no avanza solo: no lo prepares hasta ver el pago acreditado.",
  PAYMENT_STUCK:
    "Consultamos varias veces al proveedor y el pago sigue sin resolverse. Revisalo en tu cuenta del proveedor antes de seguir.",
};

export type Tone = "accent" | "info" | "success" | "warning" | "danger" | "neutral";

export function statusTone(status: OrderStatus): Tone {
  switch (status) {
    case "PENDING_ACCEPTANCE":
    case "PENDING_PAYMENT":
      return "accent";
    case "ACCEPTED":
    case "PREPARING":
      return "info";
    case "READY_FOR_PICKUP":
    case "READY_FOR_DELIVERY":
    case "OUT_FOR_DELIVERY":
    case "PICKED_UP":
    case "DELIVERED":
      return "warning";
    case "COMPLETED":
      return "success";
    default:
      return "neutral";
  }
}

export function paymentTone(status: PaymentStatus): Tone {
  switch (status) {
    case "PAID":
    case "REFUNDED":
      return "success";
    case "REFUND_PENDING":
    case "FAILED":
      return "danger";
    case "VOIDED":
      return "neutral";
    default:
      return "warning";
  }
}

/** "hace 4 min", "hace 1 h 5 min", según la hora del servidor (no la del navegador). */
export function waitingLabel(placedAt: string, serverNow: string): string {
  const minutes = Math.max(0, Math.floor((Date.parse(serverNow) - Date.parse(placedAt)) / 60_000));
  if (minutes < 1) return "recién";
  if (minutes < 60) return `hace ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h >= 24) return `hace ${Math.floor(h / 24)} d`;
  return m ? `hace ${h} h ${m} min` : `hace ${h} h`;
}

export function timeLabel(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("es-UY", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
}

export function dateTimeLabel(iso: string): string {
  return new Intl.DateTimeFormat("es-UY", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
}

const EVENT_LABELS: Record<string, string> = {
  order_created: "Pedido recibido",
  order_accepted: "Aceptado",
  order_rejected: "Rechazado",
  order_preparing: "En preparación",
  order_ready: "Listo para retirar",
  order_out_for_delivery: "Salió para entregar",
  order_fulfilled: "Entregado",
  order_completed: "Completado",
  order_cancelled: "Cancelado",
  order_expired: "Venció sin respuesta",
  order_attention_required: "Necesita atención",
  payment_processing: "Pago en proceso",
  payment_failed: "Pago rechazado",
  payment_confirmed: "Cobro registrado",
  payment_mismatch: "Pago con monto distinto",
  refund_required: "Devolución pendiente",
  refund_completed: "Devolución registrada",
  stock_released: "Unidades devueltas al stock",
  request_opened: "Solicitud del comprador",
  request_decided: "Solicitud respondida",
};

export function eventLabel(event: Pick<OrderEvent, "type" | "toStatus">, fulfillment: "PICKUP" | "DELIVERY"): string {
  if (event.type === "order_fulfilled") return fulfillment === "PICKUP" ? "Retirado" : "Entregado";
  return EVENT_LABELS[event.type] ?? event.type;
}

export function actorLabel(event: Pick<OrderEvent, "actorType" | "actorName">): string {
  if (event.actorName) return event.actorName;
  switch (event.actorType) {
    case "BUYER":
      return "Comprador";
    case "SYSTEM":
      return "Flikker";
    case "PROVIDER":
      return "Proveedor de pagos";
    default:
      return "Equipo";
  }
}

/** Botón principal y secundarios del detalle. El dinero va aparte. */
export function splitActions(actions: OrderAction[]) {
  const secondary = actions.filter((a) => a.action === "REJECT" || a.action === "CANCEL");
  const primary = actions.filter((a) => a.action !== "REJECT" && a.action !== "CANCEL");
  return { primary, secondary };
}

/** Texto de la advertencia antes de cerrar un pedido cobrado. */
export function paidCloseWarning(detail: Pick<OrderDetail, "payment" | "totals">, money: (v: string) => string): string | null {
  if (detail.payment.status !== "PAID") return null;
  return `Este pedido ya está cobrado (${money(detail.totals.total)}). Cancelarlo no devuelve el dinero automáticamente: vas a tener que hacer la devolución.`;
}

export function money(value: string, currency: string): string {
  const n = Number(value);
  const formatted = new Intl.NumberFormat("es-UY", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(n);
  return `${currency === "UYU" ? "$" : currency} ${formatted}`;
}
