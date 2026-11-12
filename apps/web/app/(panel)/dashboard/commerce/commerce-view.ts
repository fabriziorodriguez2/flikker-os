/**
 * Tipos y reglas de presentación de Flikker Commerce. El backend decide
 * estados, permisos y validaciones; acá solo se elige qué pantalla mostrar.
 */

export type CommerceStatus =
  | "DISABLED"
  | "SETUP_IN_PROGRESS"
  | "CONFIGURED_UNPUBLISHED"
  | "ACTIVE"
  | "PAUSED";

export const COMMERCE_SETUP_STEPS = 6;

export interface CommerceOffer {
  label: string;
  priceAmount: number;
  currency: string;
}

export interface CommerceBranch {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
}

export interface CommerceView {
  status: CommerceStatus;
  enabled: boolean;
  setupStep: number;
  introSeen: boolean;
  configuredAt: string | null;
  entitlement: { canConfigure: boolean; offer: CommerceOffer | null };
  publication: {
    canPublish: boolean;
    blockers: { code: string; message: string }[];
  };
  prefill: {
    publicName: string;
    description: string | null;
    logoUrl: string | null;
    primaryColor: string | null;
    secondaryColor: string | null;
    phone: string | null;
    email: string | null;
    country: string;
    currency: string;
    timezone: string;
    branches: CommerceBranch[];
  };
  store: Record<string, unknown> | null;
}

export type CommerceScreen = "presentation" | "setup" | "admin";

/**
 * Qué ve el dueño al entrar a Tienda online. Desactivado = presentación
 * comercial (nunca un formulario directo); en configuración = retomar el
 * onboarding; configurada = administración.
 */
export function commerceScreen(status: CommerceStatus): CommerceScreen {
  if (status === "DISABLED") return "presentation";
  if (status === "SETUP_IN_PROGRESS") return "setup";
  return "admin";
}

export function setupProgress(step: number) {
  const current = Math.min(Math.max(step, 1), COMMERCE_SETUP_STEPS);
  return {
    current,
    total: COMMERCE_SETUP_STEPS,
    percent: Math.round(((current - 1) / COMMERCE_SETUP_STEPS) * 100),
    label: `Paso ${current} de ${COMMERCE_SETUP_STEPS}`,
  };
}

export function statusLabel(status: CommerceStatus): string {
  switch (status) {
    case "DISABLED":
      return "Desactivada";
    case "SETUP_IN_PROGRESS":
      return "En configuración";
    case "CONFIGURED_UNPUBLISHED":
      return "Configurada · Pendiente de publicación";
    case "ACTIVE":
      return "Publicada";
    case "PAUSED":
      return "Pausada";
  }
}

export function formatOffer(offer: CommerceOffer): string {
  return `${offer.currency} ${new Intl.NumberFormat("es-UY").format(offer.priceAmount)}`;
}

/** Mensaje de error de la API (proxy), o uno genérico en criollo. */
export async function readApiError(response: Response): Promise<string> {
  const data: unknown = await response.json().catch(() => null);
  if (data && typeof data === "object" && "message" in data) {
    const message = (data as { message: unknown }).message;
    if (typeof message === "string") return message;
    if (Array.isArray(message)) return message.map(String).join(" ");
  }
  return "No pudimos guardar. Probá de nuevo.";
}
