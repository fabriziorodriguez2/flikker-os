import { useSyncExternalStore } from "react";

/**
 * C3.4 — Avisos del panel: tipos y reglas puras (sonido, reconexión,
 * estados). La base es la fuente de verdad; el tiempo real solo avisa.
 */

export interface OrderAlert {
  id: string;
  seq: number;
  orderId: string | null;
  kind: string;
  message: string;
  test: boolean;
  createdAt: string;
  state: "NEW" | "READ" | "HANDLED";
  sound: boolean;
}

export interface AlertsList {
  alerts: OrderAlert[];
  unread: number;
  open: number;
  lastSeq: number;
}

export const ALERT_LABEL: Record<string, string> = {
  NEW_ORDER: "Nuevo pedido",
  ATTENTION_DELAY: "Sin responder",
  EXPIRING_SOON: "Por vencer",
  CANCELLATION_REQUEST: "Cancelación",
  RETURN_REQUEST: "Devolución",
  WITHDRAWAL_REQUEST: "Arrepentimiento",
  DELIVERY_ISSUE: "Entrega con problema",
  PAYMENT_REVIEW: "Pago a revisar",
  NOTIFICATION_FAILED: "Aviso no enviado",
};

export const STATE_LABEL: Record<OrderAlert["state"], string> = {
  NEW: "Nuevo",
  READ: "Visto",
  HANDLED: "Gestionado",
};

/** Reconexión: 1 s, 2 s, 4 s… hasta 30 s. */
export function reconnectDelay(attempt: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.max(0, attempt));
}

/**
 * ¿Suena esta alerta? Solo si el comercio activó el sonido, la alerta es de
 * las que suenan, sigue sin ver y nunca sonó antes (aunque llegue dos veces:
 * por reconexión o por la consulta de respaldo).
 */
export function shouldPlay(alert: OrderAlert, played: ReadonlySet<string>, enabled: boolean): boolean {
  return enabled && alert.sound && alert.state === "NEW" && !played.has(alert.id);
}

/** Pedidos con algún aviso sin ver (para marcar la tarjeta como "Nuevo"). */
export function unseenOrderIds(alerts: OrderAlert[]): Set<string> {
  return new Set(alerts.filter((a) => a.state === "NEW" && a.orderId).map((a) => a.orderId!));
}

/** Une avisos por id (lo que llega en vivo pisa lo viejo), más nuevos primero. */
export function mergeAlerts(current: OrderAlert[], incoming: OrderAlert[], limit = 50): OrderAlert[] {
  const byId = new Map(current.map((a) => [a.id, a]));
  for (const a of incoming) byId.set(a.id, a);
  return [...byId.values()].sort((x, y) => y.seq - x.seq).slice(0, limit);
}

const PLAYED_KEY = "flk-orders-played";
const SOUND_KEY = "flk-orders-sound";

export function loadPlayed(): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(PLAYED_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

export function savePlayed(played: Set<string>) {
  try {
    sessionStorage.setItem(PLAYED_KEY, JSON.stringify([...played].slice(-200)));
  } catch {
    /* sin almacenamiento: solo se pierde el recuerdo entre recargas */
  }
}

const noopSubscribe = () => () => undefined;

/**
 * "La última vez tenía el sonido activado" (para sugerir reactivarlo). Se lee
 * recién en el navegador: el HTML del servidor siempre dice que no, así no
 * hay diferencia al hidratar.
 */
export function useSoundHint(): boolean {
  return useSyncExternalStore(noopSubscribe, loadSoundPreference, () => false);
}

export function loadSoundPreference(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) === "on";
  } catch {
    return false;
  }
}

export function saveSoundPreference(on: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, on ? "on" : "off");
  } catch {
    /* preferencia solo de este navegador */
  }
}
