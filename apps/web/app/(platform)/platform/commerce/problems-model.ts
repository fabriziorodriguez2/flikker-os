/**
 * C3.5 — Flikker admin → Pedidos con problemas: tipos y reglas puras.
 * Las reparaciones las ejecuta el motor del backend (auditadas e
 * idempotentes); acá solo se decide qué botón corresponde a cada problema.
 */

export type ProblemKey =
  | "PAYMENTS_PROCESSING"
  | "PAID_UNANSWERED"
  | "PAYMENT_REVIEW"
  | "OUTBOX_DEAD"
  | "NOTIFICATIONS_DEAD"
  | "REFUNDS_PENDING"
  | "RESERVATIONS_INCONSISTENT"
  | "REQUESTS_OPEN";

export interface ProblemItem {
  orderId: string;
  businessId: string;
  storeId: string;
  number: number;
  test: boolean;
  since: string;
  detail: string;
  refId?: string;
}

export interface ProblemGroup {
  key: ProblemKey;
  title: string;
  items: ProblemItem[];
}

export interface ProblemsResponse {
  generatedAt: string;
  groups: ProblemGroup[];
}

export interface OpsSnapshot {
  outbox: { pending: number; processing: number; dead: number; oldestPendingSeconds: number; lagging: boolean };
  notifications24h: { sent: number; failed: number; dead: number; skipped: number; pending: number };
  orders: { needingIntervention: number; expired24h: number; waitingAcceptance: number };
  alertsOpen: number;
}

export interface IntegrityReport {
  ok: boolean;
  violations: Record<string, string[]>;
}

export type RepairKind = "retry-notification" | "requeue-event" | "reconcile-payment" | "sweep-store";

export interface Repair {
  kind: RepairKind;
  label: string;
  /** Ruta del proxy (POST). */
  path: string;
  /** Qué hace, en una línea, para confirmar antes de ejecutar. */
  explain: string;
}

/**
 * Reparación disponible para un problema. Solo las que pasan por el motor;
 * lo que necesita una decisión del comercio (aceptar, devolver dinero,
 * responder una solicitud) no tiene botón acá: se le avisa al comercio.
 */
export function repairFor(key: ProblemKey, item: ProblemItem): Repair | null {
  const id = item.refId ? encodeURIComponent(item.refId) : null;
  switch (key) {
    case "NOTIFICATIONS_DEAD":
      return id
        ? {
            kind: "retry-notification",
            label: "Reintentar aviso",
            path: `/api/proxy/platform/commerce/notifications/${id}/retry`,
            explain: "Vuelve a poner el aviso en la cola. Respeta el orden del pedido y no se manda si quedó obsoleto.",
          }
        : null;
    case "OUTBOX_DEAD":
      return id
        ? {
            kind: "requeue-event",
            label: "Reprocesar evento",
            path: `/api/proxy/platform/commerce/outbox/${id}/requeue`,
            explain: "Vuelve a procesar el evento. Sus efectos son idempotentes: no duplica avisos ni alertas.",
          }
        : null;
    case "PAYMENTS_PROCESSING":
    case "PAYMENT_REVIEW":
      return id && key === "PAYMENTS_PROCESSING"
        ? {
            kind: "reconcile-payment",
            label: "Consultar al proveedor",
            path: `/api/proxy/platform/commerce/payments/${id}/reconcile`,
            explain: "Consulta el estado real del pago. Lo decide el proveedor; nunca reabre un pedido cerrado.",
          }
        : null;
    case "RESERVATIONS_INCONSISTENT":
      return {
        kind: "sweep-store",
        label: "Barrer la tienda",
        path: `/api/proxy/platform/commerce/stores/${encodeURIComponent(item.storeId)}/sweep`,
        explain: "Corre el barrido del motor: vence lo vencido y libera reservas huérfanas. Nada más.",
      };
    default:
      return null;
  }
}

/** Texto para lo que no tiene botón: quién lo resuelve. */
export const OWNER_ACTION: Partial<Record<ProblemKey, string>> = {
  PAID_UNANSWERED: "Lo resuelve el comercio: aceptar o rechazar (y devolver).",
  PAYMENT_REVIEW: "Revisar con el comercio en su cuenta del proveedor.",
  REFUNDS_PENDING: "El comercio devuelve el dinero por fuera y lo registra en Pedidos.",
  REQUESTS_OPEN: "El comercio tiene que responder la solicitud del comprador.",
};

export function ageLabel(since: string, now: string): string {
  const minutes = Math.max(0, Math.floor((Date.parse(now) - Date.parse(since)) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} días`;
}

export function totalProblems(groups: ProblemGroup[], includeTest: boolean): number {
  return groups.reduce((n, g) => n + g.items.filter((i) => includeTest || !i.test).length, 0);
}
