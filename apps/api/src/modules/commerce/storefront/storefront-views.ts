import { createHash } from 'crypto';
import type {
  CommerceModifierGroup,
  CommerceModifierOption,
  CommerceProductVariant,
} from '@prisma/client';
import type { StorefrontImage } from '../media/commerce-media.service';
import type { ThemeSettings } from '../design/design-rules';
import { moneyString } from '../catalog/catalog-rules';
import {
  isAvailableNow,
  ruleLabel,
  type QuoteResult,
  type SelectionError,
} from '../catalog/pricing';
import {
  validateClosedDates,
  validateWeeklyHours,
  WEEKDAYS,
  type TimeInterval,
  type Weekday,
  type WeeklyHours,
} from '../setup-rules';

/**
 * C2.4 — Contrato público de la tienda (`StorefrontData`).
 *
 * Es lo ÚNICO que sale hacia la tienda pública y la vista previa, y lo que
 * va a recibir cualquier tema futuro. Se arma con listas explícitas de
 * campos: nunca se esparce una fila de la base. Así no se filtran `businessId`,
 * SKU, stock exacto, versiones, IDs de auditoría ni configuración interna.
 */

export type StorefrontMode = 'public' | 'preview';

/** Imagen de marca: URL directa o, si está guardada en la base, una versión para pedirla aparte. */
export type BrandImage = { url: string } | { version: string };

export interface StorefrontStore {
  subdomain: string | null;
  name: string;
  description: string | null;
  logo: BrandImage | null;
  cover: BrandImage | null;
  colors: { primary: string | null; secondary: string | null };
  currency: string;
  timezone: string;
  contact: { phone: string | null; email: string | null };
  location: {
    address: string | null;
    city: string | null;
    region: string | null;
    /** Solo si el dueño confirmó el pin. */
    coordinates: { lat: number; lng: number } | null;
  };
  fulfillment: {
    pickup: boolean;
    delivery: boolean;
    prepTimeMinutes: number | null;
    minOrderAmount: string | null;
    zones: {
      name: string;
      fee: string;
      etaMinMinutes: number | null;
      etaMaxMinutes: number | null;
    }[];
  };
  hours: {
    order: WeeklyHours | null;
    pickup: WeeklyHours | null;
    delivery: WeeklyHours | null;
    /** Próximos días cerrados ("YYYY-MM-DD"), como mucho 30 días adelante. */
    closedDates: string[];
    /** Según el horario de pedidos, en la hora local de la tienda. */
    openNow: boolean | null;
  };
  policies: {
    buyerInstructions: string | null;
    cancellationPolicy: string | null;
  };
}

export interface StorefrontCategory {
  id: string;
  slug: string;
  name: string;
  description: string | null;
}

export interface StorefrontProductCard {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  categoryId: string | null;
  currency: string;
  /** Producto simple: su precio. Con variantes: el más bajo. */
  price: string;
  /** Con variantes y precios distintos: el más alto. */
  priceTo: string | null;
  compareAtPrice: string | null;
  hasVariants: boolean;
  /** Tiene variantes o adicionales: el detalle pide elegir. */
  customizable: boolean;
  available: boolean;
  image: StorefrontImage | null;
}

export interface StorefrontVariant {
  id: string;
  name: string;
  price: string;
  available: boolean;
}

export interface StorefrontOption {
  id: string;
  name: string;
  priceDelta: string;
  available: boolean;
}

export interface StorefrontModifierGroup {
  id: string;
  name: string;
  description: string | null;
  multiple: boolean;
  minSelect: number;
  maxSelect: number;
  required: boolean;
  rule: string;
  options: StorefrontOption[];
}

export interface StorefrontProductDetail extends Omit<
  StorefrontProductCard,
  'image'
> {
  images: StorefrontImage[];
  variantAxis: string | null;
  variants: StorefrontVariant[];
  modifierGroups: StorefrontModifierGroup[];
}

/** C2.5 — Tema efectivo y opciones de diseño ya normalizadas. */
export interface StorefrontDesign {
  theme: { key: string; version: number };
  settings: ThemeSettings;
}

export interface StorefrontData {
  mode: StorefrontMode;
  store: StorefrontStore;
  design: StorefrontDesign;
  categories: StorefrontCategory[];
  products: StorefrontProductCard[];
  /** Destacados en su orden, con las mismas reglas públicas (vacío = no hay). */
  featured: StorefrontProductCard[];
  /** Solo en la vista previa: lo que el público NO va a ver. */
  preview: StorefrontPreviewInfo | null;
  /** Ninguna compra es posible todavía (C3). */
  ordering: StorefrontOrdering;
}

/**
 * C3.1 — Qué puede hacer quien mira la tienda.
 *  - `enabled`: comprar de verdad. Siempre false hasta C3.3 + publicación.
 *  - `cart`: "demo" = carrito de prueba (solo en la vista previa del dueño;
 *    no crea pedidos ni cobra); "off" = sin carrito (tienda pública en C3.1).
 *  - `cartScope`: clave del carrito en el navegador. Una por tienda y por
 *    modo: la vista previa y la tienda pública nunca comparten carrito, y dos
 *    tiendas tampoco (aunque cambien de subdominio).
 */
export interface StorefrontOrdering {
  enabled: false;
  cart: 'demo' | 'off';
  cartScope: string;
}

/** La tienda pública todavía no tiene carrito (C3.1 lo prueba en la vista previa). */
export const PUBLIC_CART_ENABLED = false;

/**
 * C5.2 — ¿La tienda pública acepta pedidos? En producción, solo
 * `PUBLIC_CART_ENABLED` (apagado). Para probar compras reales en un entorno
 * LOCAL aislado (pedido con efectivo → sello), `COMMERCE_LOCAL_PUBLIC_CART=1`
 * lo habilita, y se ignora siempre con `NODE_ENV=production`.
 */
export function publicCartEnabled(
  env: { NODE_ENV?: string; COMMERCE_LOCAL_PUBLIC_CART?: string } = process.env,
): boolean {
  if (PUBLIC_CART_ENABLED) return true;
  return (
    env.NODE_ENV !== 'production' && env.COMMERCE_LOCAL_PUBLIC_CART === '1'
  );
}

export function orderingFor(
  storeId: string,
  mode: StorefrontMode,
): StorefrontOrdering {
  return {
    enabled: false,
    cart: mode === 'preview' || publicCartEnabled() ? 'demo' : 'off',
    cartScope: `${mode}:${storeId}`,
  };
}

export interface StorefrontPreviewInfo {
  status: string;
  published: boolean;
  publicHost: string | null;
  hiddenProducts: { draft: number; inactive: number };
}

/** Lo que devuelve la cotización pública: sin snapshot (lleva SKU) ni datos internos. */
export interface PublicQuote {
  ok: boolean;
  complete: boolean;
  available: boolean;
  currency: string;
  basePrice: string;
  optionsTotal: string;
  unitPrice: string;
  quantity: number;
  total: string;
  errors: { code: string; message: string; groupId?: string }[];
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Solo `#rrggbb`: nada que pueda inyectar CSS en el tema. */
export function safeColor(value: string | null | undefined): string | null {
  const v = value?.trim();
  return v && HEX.test(v) ? v.toLowerCase() : null;
}

/** Imagen de marca: las URL https pasan; los data URI se piden aparte por versión. */
export function brandImage(
  value: string | null | undefined,
  mode: StorefrontMode,
): BrandImage | null {
  const v = value?.trim();
  if (!v) return null;
  if (v.startsWith('data:image/')) {
    // En la vista previa (el dueño, dentro del panel) va directo; en la
    // tienda pública se sirve por un endpoint con caché, no dentro del HTML.
    return mode === 'preview' ? { url: v } : { version: contentVersion(v) };
  }
  if (/^https:\/\//i.test(v)) return { url: v };
  return null;
}

export function contentVersion(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/** Decodifica un data URI de imagen (solo tipos de imagen conocidos). */
export function decodeImageDataUri(
  value: string | null | undefined,
): { contentType: string; bytes: Buffer } | null {
  const match = value
    ?.trim()
    .match(
      /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml));base64,([A-Za-z0-9+/=]+)$/,
    );
  if (!match) return null;
  // SVG de un tercero podría llevar scripts: no se sirve.
  if (match[1] === 'image/svg+xml') return null;
  return { contentType: match[1], bytes: Buffer.from(match[2], 'base64') };
}

function hoursOrNull(value: unknown): WeeklyHours | null {
  if (!value) return null;
  const parsed = validateWeeklyHours(value);
  if (!parsed.ok) return null;
  return Object.keys(parsed.value).length ? parsed.value : null;
}

function localParts(now: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday.toLowerCase().slice(0, 3) as Weekday,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

const toMinutes = (hhmm: string) =>
  hhmm === '24:00'
    ? 1440
    : Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * ¿Abierto ahora según el horario semanal? Respeta intervalos que cruzan la
 * medianoche (abre 20:00, cierra 02:00) y los días cerrados. Null = sin
 * horario cargado (no se inventa "abierto").
 */
export function openNow(
  hours: WeeklyHours | null,
  closedDates: string[],
  timeZone: string,
  now = new Date(),
): boolean | null {
  if (!hours) return null;
  let local: ReturnType<typeof localParts>;
  try {
    local = localParts(now, timeZone);
  } catch {
    return null;
  }
  const closedToday = closedDates.includes(local.date);
  const today: TimeInterval[] = hours[local.weekday] ?? [];
  if (!closedToday) {
    for (const i of today) {
      const open = toMinutes(i.open);
      const close = toMinutes(i.close);
      if (close > open) {
        if (local.minutes >= open && local.minutes < close) return true;
      } else if (local.minutes >= open) {
        return true;
      }
    }
  }
  // Lo que quedó abierto desde ayer después de medianoche.
  const idx = WEEKDAYS.indexOf(local.weekday);
  const yesterday: TimeInterval[] =
    hours[WEEKDAYS[(idx + WEEKDAYS.length - 1) % WEEKDAYS.length]] ?? [];
  for (const i of yesterday) {
    const open = toMinutes(i.open);
    const close = toMinutes(i.close);
    if (close <= open && local.minutes < close) return true;
  }
  return false;
}

export interface StoreRow {
  subdomain: string | null;
  publicName: string | null;
  description: string | null;
  logoUrl: string | null;
  coverImageUrl: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  phone: string | null;
  email: string | null;
  addressLine: string | null;
  city: string | null;
  region: string | null;
  latitude: number | null;
  longitude: number | null;
  locationConfirmedAt: Date | null;
  currency: string | null;
  timezone: string | null;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  orderHours: unknown;
  pickupHours: unknown;
  deliveryHours: unknown;
  closedDates: unknown;
  prepTimeMinutes: number | null;
  minOrderAmount: { toFixed(n: number): string } | null;
  buyerInstructions: string | null;
  cancellationPolicy: string | null;
}

export interface BusinessRow {
  name: string;
  shortBio: string | null;
  description: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  currency: string;
  timezone: string | null;
}

export interface ZoneRow {
  name: string;
  fee: { toFixed(n: number): string };
  etaMinMinutes: number | null;
  etaMaxMinutes: number | null;
}

const text = (v: string | null | undefined) => {
  const t = v?.trim();
  return t ? t : null;
};

export function storeView(
  store: StoreRow,
  business: BusinessRow,
  zones: ZoneRow[],
  mode: StorefrontMode,
  now = new Date(),
): StorefrontStore {
  const timezone = store.timezone || business.timezone || 'America/Montevideo';
  const order = hoursOrNull(store.orderHours);
  const closedParsed = validateClosedDates(store.closedDates ?? []);
  const today = localParts(now, timezone).date;
  const limit = localParts(
    new Date(now.getTime() + 30 * 86_400_000),
    timezone,
  ).date;
  const closedDates = closedParsed.ok
    ? closedParsed.value.filter((d) => d >= today && d <= limit).sort()
    : [];
  const confirmed =
    store.locationConfirmedAt &&
    store.latitude !== null &&
    store.longitude !== null;
  return {
    subdomain: store.subdomain,
    name: text(store.publicName) ?? business.name,
    description:
      text(store.description) ??
      text(business.shortBio) ??
      text(business.description),
    logo: brandImage(store.logoUrl ?? business.logoUrl, mode),
    cover: brandImage(store.coverImageUrl, mode),
    colors: {
      primary: safeColor(store.primaryColor ?? business.primaryColor),
      secondary: safeColor(store.secondaryColor ?? business.secondaryColor),
    },
    currency: store.currency || business.currency || 'UYU',
    timezone,
    contact: { phone: text(store.phone), email: text(store.email) },
    location: {
      address: text(store.addressLine),
      city: text(store.city),
      region: text(store.region),
      coordinates: confirmed
        ? { lat: store.latitude!, lng: store.longitude! }
        : null,
    },
    fulfillment: {
      pickup: store.pickupEnabled,
      delivery: store.deliveryEnabled,
      prepTimeMinutes: store.prepTimeMinutes,
      minOrderAmount: store.minOrderAmount
        ? store.minOrderAmount.toFixed(2)
        : null,
      zones: store.deliveryEnabled
        ? zones.slice(0, 100).map((z) => ({
            name: z.name,
            fee: z.fee.toFixed(2),
            etaMinMinutes: z.etaMinMinutes,
            etaMaxMinutes: z.etaMaxMinutes,
          }))
        : [],
    },
    hours: {
      order,
      pickup: store.pickupEnabled ? hoursOrNull(store.pickupHours) : null,
      delivery: store.deliveryEnabled ? hoursOrNull(store.deliveryHours) : null,
      closedDates,
      openNow: openNow(order, closedDates, timezone, now),
    },
    policies: {
      buyerInstructions: text(store.buyerInstructions),
      cancellationPolicy: text(store.cancellationPolicy),
    },
  };
}

/** Variantes que se ofrecen (las apagadas o archivadas no se muestran). */
export function publicVariants(
  variants: CommerceProductVariant[],
  now: Date,
): StorefrontVariant[] {
  return variants
    .filter((v) => !v.archivedAt && v.enabled)
    .sort((a, b) => a.position - b.position)
    .map((v) => ({
      id: v.id,
      name: v.name,
      price: moneyString(v.price)!,
      available: isAvailableNow(v, now),
    }));
}

export function publicGroups(
  groups: (CommerceModifierGroup & { options: CommerceModifierOption[] })[],
  now: Date,
): StorefrontModifierGroup[] {
  return groups
    .filter((g) => !g.archivedAt)
    .map((g) => ({
      id: g.id,
      name: g.name,
      description: g.description,
      multiple: g.multiple,
      minSelect: g.minSelect,
      maxSelect: g.maxSelect,
      required: g.minSelect > 0,
      rule: ruleLabel(g),
      options: g.options
        .filter((o) => !o.archivedAt && o.enabled)
        .sort((a, b) => a.position - b.position)
        .map((o) => ({
          id: o.id,
          name: o.name,
          priceDelta: moneyString(o.priceDelta)!,
          available: isAvailableNow(o, now),
        })),
    }));
}

/** Mensajes para quien compra (los del panel hablan con el dueño). */
function publicError(
  e: SelectionError,
  axis: string | null,
): PublicQuote['errors'][number] {
  const base = { code: e.code, ...(e.groupId ? { groupId: e.groupId } : {}) };
  switch (e.code) {
    case 'VARIANT_REQUIRED':
      return {
        ...base,
        message: axis ? `Elegí ${axis.toLowerCase()}.` : 'Elegí una opción.',
      };
    case 'GROUP_IMPOSSIBLE':
      return {
        ...base,
        message: 'Este producto no se puede pedir en este momento.',
      };
    case 'PRODUCT_UNAVAILABLE':
      return { ...base, message: 'Este producto está agotado por ahora.' };
    default:
      return { ...base, message: e.message };
  }
}

export function publicQuote(q: QuoteResult, axis: string | null): PublicQuote {
  return {
    ok: q.ok,
    complete: q.complete,
    available: q.available,
    currency: q.currency,
    basePrice: q.basePrice,
    optionsTotal: q.optionsTotal,
    unitPrice: q.unitPrice,
    quantity: q.quantity,
    total: q.total,
    errors: q.errors.map((e) => publicError(e, axis)),
  };
}

export function clip(value: string | null, max: number): string | null {
  if (!value) return null;
  const t = value.trim();
  if (t.length <= max) return t || null;
  return `${t.slice(0, max - 1).trimEnd()}…`;
}
