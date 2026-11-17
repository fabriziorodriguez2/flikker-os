/**
 * C4.1 — Commerce → Pagos → Mercado Pago: tipos y reglas puras de la pantalla.
 * El estado lo decide la API; acá solo se traduce a texto y acciones.
 * Nunca llega (ni se muestra) un token, una public key ni un secreto.
 */

export type MpStatus = "NOT_CONNECTED" | "CONNECTING" | "CONNECTED" | "EXPIRED" | "REAUTH_REQUIRED" | "DISCONNECTED";

export interface MpAccountView {
  available: boolean;
  unavailableReason: string | null;
  mode: "SIMULATED" | "LIVE" | null;
  environment: "TEST" | "PRODUCTION";
  status: MpStatus;
  account: { mpUserId: string; nickname: string | null; emailMasked: string | null; siteId: string | null } | null;
  connectedAt: string | null;
  expiresAt: string | null;
  lastError: { code: string; at: string } | null;
  checkoutEnabled: false;
  oauthVerified: boolean;
}

export type Tone = "success" | "warning" | "danger" | "neutral" | "info";

export interface StatusCopy {
  label: string;
  tone: Tone;
  text: string;
  /** Acción principal disponible. */
  action: "connect" | "reconnect" | "retry" | null;
  canDisconnect: boolean;
}

export const STATUS_COPY: Record<MpStatus, StatusCopy> = {
  NOT_CONNECTED: {
    label: "No conectado",
    tone: "neutral",
    text: "Conectá tu cuenta de Mercado Pago para cobrar online. El dinero se acredita directo en tu cuenta: Flikker no lo recibe ni lo retiene.",
    action: "connect",
    canDisconnect: false,
  },
  CONNECTING: {
    label: "Conectando",
    tone: "info",
    text: "Empezaste la vinculación. Terminala en Mercado Pago; si cerraste esa pestaña, podés volver a empezar.",
    action: "retry",
    canDisconnect: false,
  },
  CONNECTED: {
    label: "Conectado",
    tone: "success",
    text: "Tu cuenta quedó vinculada. Cuando se habiliten los cobros online, lo que pague tu cliente se acredita en esta cuenta.",
    action: null,
    canDisconnect: true,
  },
  EXPIRED: {
    label: "Credenciales vencidas",
    tone: "warning",
    text: "La autorización venció y estamos intentando renovarla. Si el aviso sigue, volvé a conectar la cuenta.",
    action: "reconnect",
    canDisconnect: true,
  },
  REAUTH_REQUIRED: {
    label: "Requiere reconexión",
    tone: "danger",
    text: "Mercado Pago ya no acepta la autorización (por ejemplo, se quitó el permiso desde tu cuenta). Volvé a conectarla para cobrar online.",
    action: "reconnect",
    canDisconnect: true,
  },
  DISCONNECTED: {
    label: "Desconectado",
    tone: "neutral",
    text: "Desconectaste la cuenta: Flikker borró sus credenciales. Podés volver a conectarla cuando quieras.",
    action: "connect",
    canDisconnect: false,
  },
};

const ERROR_TEXT: Record<string, string> = {
  REFRESH_REJECTED: "Mercado Pago rechazó la renovación de la autorización.",
  REFRESH_PROVIDER_UNAVAILABLE: "Mercado Pago no respondió al renovar la autorización. Lo volvemos a intentar solos.",
  ACCESS_TOKEN_EXPIRED: "La autorización venció.",
  TOKEN_REJECTED: "Mercado Pago rechazó la autorización al usarla.",
  APP_UNLINKED: "La cuenta desvinculó a Flikker desde Mercado Pago.",
  REFRESH_ACCOUNT_MISMATCH: "Mercado Pago devolvió otra cuenta al renovar. Por seguridad, hay que volver a conectar.",
  CREDENTIAL_UNREADABLE: "No pudimos leer las credenciales guardadas. Hay que volver a conectar.",
};

export function errorText(code: string): string {
  return ERROR_TEXT[code] ?? "Hubo un problema con la autorización.";
}

export function environmentLabel(env: MpAccountView["environment"]): { label: string; text: string } {
  return env === "PRODUCTION"
    ? { label: "Producción", text: "Cuenta real: los cobros mueven dinero." }
    : { label: "Pruebas", text: "Entorno de pruebas: nada de lo que se haga acá mueve dinero real." };
}

export function unavailableText(reason: string | null): string {
  return reason === "DISABLED"
    ? "La conexión con Mercado Pago todavía no está habilitada en Flikker. Mientras tanto, tu tienda sigue cobrando en efectivo."
    : "La conexión con Mercado Pago no está disponible en este momento. Tu tienda sigue cobrando en efectivo.";
}

export function shortDate(iso: string | null): string | null {
  if (!iso) return null;
  return new Intl.DateTimeFormat("es-UY", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Montevideo" }).format(new Date(iso));
}

/** Resultado de la vuelta del OAuth → mensaje para el comercio. */
export type CallbackOutcome =
  | { kind: "connected"; title: string; text: string }
  | { kind: "denied"; title: string; text: string }
  | { kind: "error"; title: string; text: string };

export function callbackOutcome(result: { ok: true; result: string } | { ok: false; code: string | null; message: string | null }): CallbackOutcome {
  if (result.ok) {
    if (result.result === "DENIED") {
      return { kind: "denied", title: "No se conectó la cuenta", text: "Cancelaste la autorización en Mercado Pago. No se vinculó nada." };
    }
    return {
      kind: "connected",
      title: result.result === "RECONNECTED" ? "Cuenta reconectada" : "Cuenta conectada",
      text: "Tu cuenta de Mercado Pago quedó vinculada a este negocio.",
    };
  }
  return { kind: "error", title: "No se pudo conectar la cuenta", text: result.message ?? "Algo salió mal. Volvé a Pagos y empezá de nuevo." };
}

/** Lee la vuelta de Mercado Pago: state obligatorio; code o error. */
export function parseCallback(params: URLSearchParams): { state: string; code?: string; error?: string } | null {
  const state = params.get("state");
  if (!state) return null;
  const code = params.get("code") ?? undefined;
  const error = params.get("error") ?? undefined;
  if (!code && !error) return null;
  return { state, ...(code ? { code } : {}), ...(error ? { error } : {}) };
}
