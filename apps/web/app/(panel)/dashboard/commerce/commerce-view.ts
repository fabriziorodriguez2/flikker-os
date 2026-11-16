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
  store: CommerceStoreFields | null;
  zones: CommerceZone[];
  overlaps: ZoneOverlap[];
  steps: { step: number; title: string; complete: boolean; problems: string[] }[];
  /** `mitienda.<storeDomain>` */
  storeDomain: string;
  suggestedSubdomain: string;
}

export interface TimeInterval {
  open: string;
  close: string;
}
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type WeeklyHours = Partial<Record<Weekday, TimeInterval[]>>;

export interface CommerceStoreFields {
  publicName: string | null;
  description: string | null;
  logoUrl: string | null;
  coverImageUrl: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  phone: string | null;
  email: string | null;
  branchId: string | null;
  addressLine: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  latitude: number | null;
  longitude: number | null;
  /** Null con coordenadas = ubicación aproximada pendiente de confirmar. */
  locationConfirmedAt?: string | null;
  currency: string | null;
  timezone: string | null;
  subdomain: string | null;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  orderHours: WeeklyHours | null;
  pickupHours: WeeklyHours | null;
  deliveryHours: WeeklyHours | null;
  closedDates: string[] | null;
  prepTimeMinutes: number | null;
  scheduledOrdersEnabled: boolean;
  minOrderAmount: number | null;
  buyerInstructions: string | null;
  operationalContact: string | null;
  cancellationPolicy: string | null;
  maxConcurrentOrders: number | null;
  paymentIntent: { mercadoPago?: boolean; cash?: boolean; custom?: boolean } | null;
  /** C3.2 — Medios por modalidad. Null = todavía no lo configuró. */
  paymentMethods?: {
    pickup: ("CASH_ON_PICKUP" | "MERCADO_PAGO" | "CASH_ON_DELIVERY")[];
    delivery: ("CASH_ON_PICKUP" | "MERCADO_PAGO" | "CASH_ON_DELIVERY")[];
  } | null;
  /** C3.2 — Recepción de pedidos pausada. */
  ordersPause?: { paused: boolean; until: string | null; reason: string | null };
}

export type Position = [number, number];

export interface CommerceZone {
  id: string;
  name: string;
  kind: "RADIUS" | "POLYGON" | "NEIGHBORHOOD";
  centerLat: number | null;
  centerLng: number | null;
  radiusMeters: number | null;
  /** Solo zonas del editor anterior; null en un barrio. */
  geometry: { type: "Polygon"; coordinates: Position[][] } | null;
  cityId?: string | null;
  neighborhoodId?: string | null;
  color: string;
  fee: number;
  minOrderAmount: number | null;
  etaMinMinutes: number | null;
  etaMaxMinutes: number | null;
  freeShippingFrom: number | null;
  active: boolean;
  priority: number;
}

export interface ZoneOverlap {
  zoneId: string;
  otherZoneId: string;
  winnerId: string;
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
