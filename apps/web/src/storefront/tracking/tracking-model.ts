import type { BuyerRequestType, TrackingView } from "../contract";

/**
 * C3.4 — Reglas de presentación del seguimiento (puras, para probarlas).
 * El servidor decide qué se puede hacer; acá solo se arma la pantalla.
 */

export const REQUEST_TEXT: Record<BuyerRequestType, { label: string; action: string; title: string; hint: string }> = {
  CANCELLATION: {
    label: "Cancelación",
    action: "Pedir la cancelación",
    title: "Pedir la cancelación",
    hint: "El comercio ya aceptó tu pedido. Le llega tu pedido de cancelación y te responde acá.",
  },
  RETURN: {
    label: "Devolución",
    action: "Pedir una devolución",
    title: "Pedir una devolución",
    hint: "Contale qué pasó. El comercio te responde acá.",
  },
  DELIVERY_ISSUE: {
    label: "Problema con la entrega",
    action: "Hubo un problema con la entrega",
    title: "Problema con la entrega",
    hint: "Contale al comercio qué pasó con la entrega.",
  },
  WITHDRAWAL: {
    label: "Arrepentimiento",
    action: "Me arrepiento de la compra",
    title: "Derecho de arrepentimiento",
    hint: "No tenés que explicar el motivo. Queda registrado con fecha y hora.",
  },
};

export const REQUEST_STATUS: Record<string, string> = {
  OPEN: "Esperando respuesta",
  ACCEPTED: "Aceptada",
  DECLINED: "Respondida",
  WITHDRAWN_BY_BUYER: "Retirada",
};

/** Solicitudes que el comprador puede presentar ahora, en el orden en que se muestran. */
export function availableRequests(view: Pick<TrackingView, "actions">): BuyerRequestType[] {
  const out: BuyerRequestType[] = [];
  if (view.actions.requestCancellation) out.push("CANCELLATION");
  if (view.actions.reportDeliveryIssue) out.push("DELIVERY_ISSUE");
  if (view.actions.requestReturn) out.push("RETURN");
  if (view.actions.withdraw) out.push("WITHDRAWAL");
  return out;
}

/**
 * Cada cuánto se vuelve a consultar: 10 s mientras el pedido está en curso,
 * 60 s si ya terminó; con errores, espera creciente (hasta 2 min).
 */
export function nextPollMs(state: TrackingView["state"] | null, consecutiveErrors: number): number {
  if (consecutiveErrors > 0) return Math.min(120_000, 5_000 * 2 ** (consecutiveErrors - 1));
  return state === "IN_PROGRESS" || state === null ? 10_000 : 60_000;
}

export function timeLabel(iso: string | null, timeZone?: string): string | null {
  if (!iso) return null;
  return new Intl.DateTimeFormat("es-UY", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(new Date(iso));
}

export function dateLabel(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("es-UY", { day: "numeric", month: "long", timeZone }).format(new Date(iso));
}

export function etaText(view: Pick<TrackingView, "fulfillment" | "estimatedReadyAt" | "eta" | "state">, timeZone?: string): string | null {
  if (view.state !== "IN_PROGRESS") return null;
  const ready = timeLabel(view.estimatedReadyAt, timeZone);
  if (view.fulfillment === "PICKUP") return ready ? `Estimado para retirar: ${ready}` : null;
  if (view.eta?.min && view.eta?.max) return `Demora estimada de entrega: ${view.eta.min} a ${view.eta.max} min`;
  return ready ? `Estimado: ${ready}` : null;
}
