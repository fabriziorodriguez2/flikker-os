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
export interface CallbackOutcome {
  kind: "connected" | "denied" | "error";
  title: string;
  text: string;
}

const FAILED = "No se pudo conectar la cuenta";

/**
 * Códigos que la vuelta del OAuth puede mandar a la pantalla de resultado
 * (lista cerrada: nada del query se muestra tal cual).
 */
const OUTCOMES: Record<string, CallbackOutcome> = {
  CONNECTED: { kind: "connected", title: "Cuenta conectada", text: "Tu cuenta de Mercado Pago quedó vinculada a este negocio." },
  RECONNECTED: { kind: "connected", title: "Cuenta reconectada", text: "Tu cuenta de Mercado Pago volvió a quedar vinculada a este negocio." },
  DENIED: { kind: "denied", title: "No se conectó la cuenta", text: "Cancelaste la autorización en Mercado Pago. No se vinculó nada." },
  STATE_INVALID: { kind: "error", title: FAILED, text: "Este enlace de vinculación no es válido para tu sesión. Empezá de nuevo desde Pagos." },
  STATE_EXPIRED: { kind: "error", title: FAILED, text: "La vinculación tardó demasiado y venció. Empezá de nuevo desde Pagos." },
  STATE_REUSED: { kind: "error", title: FAILED, text: "Esta vinculación ya se usó. Si la cuenta no quedó conectada, empezá de nuevo desde Pagos." },
  ACCOUNT_LINKED_ELSEWHERE: { kind: "error", title: FAILED, text: "Esa cuenta de Mercado Pago ya está vinculada a otro negocio de Flikker. Desvinculala allí primero." },
  ACCOUNT_DIFFERENT: { kind: "error", title: FAILED, text: "Tu negocio ya tiene otra cuenta de Mercado Pago vinculada. Desconectala antes de vincular una distinta." },
  ACCOUNT_MISMATCH: { kind: "error", title: FAILED, text: "Mercado Pago devolvió datos de cuenta que no coinciden. No vinculamos nada; probá de nuevo." },
  ENVIRONMENT_MISMATCH: { kind: "error", title: FAILED, text: "La cuenta autorizada es de otro entorno (pruebas o producción). No vinculamos nada." },
  PROVIDER_ERROR: { kind: "error", title: FAILED, text: "Mercado Pago rechazó la autorización. Empezá de nuevo desde Pagos." },
  PROVIDER_UNAVAILABLE: { kind: "error", title: FAILED, text: "Mercado Pago no respondió. Probá de nuevo en unos minutos." },
  UNAVAILABLE: { kind: "error", title: FAILED, text: "La conexión con Mercado Pago no está disponible en este momento." },
  SESSION_EXPIRED: { kind: "error", title: FAILED, text: "Tu sesión venció en el medio. Iniciá sesión y empezá de nuevo desde Pagos." },
  IMPERSONATING: { kind: "error", title: FAILED, text: "La cuenta que cobra la vincula el comercio con su propia sesión, no un administrador de Flikker." },
  FORBIDDEN: { kind: "error", title: FAILED, text: "Solo el dueño o un administrador del negocio puede vincular Mercado Pago." },
  ERROR: { kind: "error", title: FAILED, text: "Algo salió mal. Volvé a Pagos y empezá de nuevo." },
};

export const RESULT_CODES: ReadonlySet<string> = new Set(Object.keys(OUTCOMES));

export function callbackOutcome(code: string): CallbackOutcome {
  return OUTCOMES[code] ?? OUTCOMES.ERROR;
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
