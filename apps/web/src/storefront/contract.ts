/**
 * C2.4 — Contrato de datos de la tienda (`StorefrontData`), espejo de
 * `apps/api/src/modules/commerce/storefront/storefront-views.ts`.
 *
 * Es lo único que recibe un tema. Un tema nunca llama a la API por su
 * cuenta ni ve campos fuera de este contrato: la lógica (datos, precios,
 * disponibilidad, URLs) vive fuera de la presentación.
 */

import type { ThemeSettings } from "./design";

export type StorefrontMode = "public" | "preview";

export type BrandImage = { url: string } | { version: string };

export interface TimeInterval {
  open: string;
  close: string;
}
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type WeeklyHours = Partial<Record<Weekday, TimeInterval[]>>;

export interface StoreImage {
  id: string;
  alt: string | null;
  width: number | null;
  height: number | null;
  thumbUrl: string | null;
  sizes: { url: string; width: number; height: number }[];
}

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
    closedDates: string[];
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
  price: string;
  priceTo: string | null;
  compareAtPrice: string | null;
  hasVariants: boolean;
  customizable: boolean;
  available: boolean;
  image: StoreImage | null;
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

export interface StorefrontProductDetail extends Omit<StorefrontProductCard, "image"> {
  images: StoreImage[];
  variantAxis: string | null;
  variants: StorefrontVariant[];
  modifierGroups: StorefrontModifierGroup[];
}

export interface StorefrontPreviewInfo {
  status: string;
  published: boolean;
  publicHost: string | null;
  hiddenProducts: { draft: number; inactive: number };
}

/** C2.5 — Tema efectivo y opciones de diseño (ya validadas por la API). */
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
  /** Destacados en orden (vacío = no hay; nunca se inventan). */
  featured: StorefrontProductCard[];
  preview: StorefrontPreviewInfo | null;
  ordering: StorefrontOrdering;
}

export interface StorefrontProductData {
  store: StorefrontStore;
  design: StorefrontDesign;
  product: StorefrontProductDetail;
  category: { slug: string; name: string } | null;
  preview: StorefrontPreviewInfo | null;
  ordering: StorefrontOrdering;
}

/**
 * C3.1 — Qué se puede hacer en la tienda. `cart: "demo"` = carrito de
 * prueba (solo en la vista previa del dueño; no crea pedidos ni cobra).
 * `cartScope` = clave del carrito en el navegador (una por tienda y modo).
 */
export interface StorefrontOrdering {
  enabled: false;
  cart: "demo" | "off";
  cartScope: string;
}

export type CartLineStatus = "OK" | "INVALID" | "UNAVAILABLE" | "REMOVED";

/** Cotización del carrito (espejo de `StorefrontCartQuote` de la API). */
export interface CartQuoteLine {
  key: string;
  productId: string;
  slug: string | null;
  status: CartLineStatus;
  name: string | null;
  variantName: string | null;
  options: { groupName: string; name: string; priceDelta: string }[];
  quantity: number;
  unitPrice: string | null;
  total: string | null;
  currency: string;
  errors: { code: string; message: string }[];
  image: StoreImage | null;
}

export interface CartQuote {
  demo: boolean;
  currency: string;
  lines: CartQuoteLine[];
  subtotal: string;
  itemCount: number;
  valid: boolean;
  limits: { maxLines: number; maxUnits: number; maxPerLine: number };
}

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

/**
 * Cómo arma URLs una tienda. Se resuelve en el servidor (subdominio real,
 * ruta de desarrollo `/tienda/{sub}` o vista previa) y el tema solo lo usa.
 * Solo strings: viaja a componentes de cliente.
 */
export interface StorefrontLinks {
  home: string;
  /** `${productBase}/${slug}` = detalle del producto. */
  productBase: string;
  /** Endpoint de cotización (POST); `{slug}` se reemplaza. */
  quoteTemplate: string;
  /** Logo y portada guardados en la base (solo tienda pública). */
  brandBase: string | null;
  /** C3.1 — Cotización del carrito (POST). */
  cartQuote: string;
  /** C3.2 — Página del checkout. */
  checkout: string;
  /** C3.2 — Cotización final del checkout (POST). */
  checkoutQuote: string;
  /** C3.2 — Búsqueda de la dirección de entrega (POST). */
  checkoutAddress: string;
  /** C3.3 — Confirmar el pedido (POST, con encabezado Idempotency-Key). */
  checkoutPlace: string;
  /** C3.3 — Vista previa: dónde ver el pedido de prueba en el panel. */
  ordersPanel: string | null;
  /** C3.4 — Página de seguimiento: `{token}` se reemplaza. */
  trackTemplate: string;
  /** C3.4 — API del seguimiento (GET; `/cancel` y `/requests` cuelgan de acá). */
  trackApiTemplate: string;
  /** C3.4 — Botón de arrepentimiento (página y API). */
  withdrawal: string;
  withdrawalApi: string;
  /** C3.4 — Recuperar el enlace (solo tienda pública). */
  recoverApi: string | null;
  /** C5.2 — Ingreso con Mi Flikker (OTP). Null en la vista previa y fuera del host de la tienda. */
  buyerApi?: string | null;
}

export const trackHref = (links: StorefrontLinks, token: string) => links.trackTemplate.replace("{token}", encodeURIComponent(token));
export const trackApi = (links: StorefrontLinks, token: string) => links.trackApiTemplate.replace("{token}", encodeURIComponent(token));

/** C3.4 — Lo que ve el comprador en el seguimiento. Sin datos personales. */
export interface TrackingView {
  version: number;
  updatedAt: string;
  serverTime: string;
  test: boolean;
  number: number;
  placedAt: string;
  status: { title: string; detail: string };
  state: "IN_PROGRESS" | "DONE" | "CLOSED";
  fulfillment: FulfillmentMode;
  steps: { key: string; label: string; state: "done" | "current" | "todo"; at: string | null }[];
  estimatedReadyAt: string | null;
  eta: { min: number | null; max: number | null } | null;
  store: { name: string; phone: string | null; email: string | null; address: string | null; pickupInstructions: string | null };
  delivery: { address: string; neighborhood: string | null } | null;
  items: { name: string; variant: string | null; options: string[]; quantity: number; total: string }[];
  totals: { subtotal: string; deliveryFee: string; total: string; currency: string };
  payment: { status: string; title: string; detail: string; amount: string };
  requests: { type: BuyerRequestType; status: string; receiptNumber: string; createdAt: string; storeResponse: string | null }[];
  actions: { cancel: boolean; requestCancellation: boolean; requestReturn: boolean; reportDeliveryIssue: boolean; withdraw: boolean };
  withdrawal: { summary: string | null; deadline: string | null; outOfTerm: boolean; buttonRequired: boolean };
  /** C3.5 — Negocio suspendido: se ve el pedido y el contacto, sin acciones. */
  readOnly?: boolean;
}

export type BuyerRequestType = "CANCELLATION" | "RETURN" | "WITHDRAWAL" | "DELIVERY_ISSUE";

export interface RequestReceipt {
  type: BuyerRequestType;
  receiptNumber: string;
  status: string;
  createdAt: string;
  outOfTerm: boolean;
}

/** C3.3 — Respuesta de "Confirmar pedido". Sin datos personales. */
export interface PlacedOrder {
  id: string;
  number: number;
  status: string;
  paymentStatus: string;
  paymentMethod: PaymentMethodCode;
  fulfillment: FulfillmentMode;
  total: string;
  currency: string;
  placedAt: string;
  estimatedReadyAt: string | null;
  test: boolean;
  /** C3.4 — Token del enlace privado de seguimiento. C3.5: null si el seguimiento está apagado (falta la clave). */
  trackingToken: string | null;
}

export interface PlaceOrderResult {
  replayed: boolean;
  order: PlacedOrder;
}

export const productHref = (links: StorefrontLinks, slug: string) => `${links.productBase}/${encodeURIComponent(slug)}`;

export const quoteHref = (links: StorefrontLinks, slug: string) =>
  links.quoteTemplate.replace("{slug}", encodeURIComponent(slug));

export function brandSrc(links: StorefrontLinks, kind: "logo" | "cover", image: BrandImage | null): string | null {
  if (!image) return null;
  if ("url" in image) return image.url;
  return links.brandBase ? `${links.brandBase}/${kind}?v=${encodeURIComponent(image.version)}` : null;
}

// ── C3.2 — Checkout (espejo de StorefrontCheckoutQuote de la API) ──

export type FulfillmentMode = "PICKUP" | "DELIVERY";
export type PaymentMethodCode = "CASH_ON_PICKUP" | "CASH_ON_DELIVERY" | "MERCADO_PAGO";
export type CheckoutStep = "cart" | "buyer" | "fulfillment" | "address" | "payment" | "summary";

export interface CheckoutNotice {
  code: string;
  message: string;
  step: CheckoutStep;
}

export interface CheckoutModeOperation {
  mode: FulfillmentMode;
  enabled: boolean;
  open: boolean | null;
  opensAt: string | null;
  hoursToday: { open: string; close: string }[];
  available: boolean;
  reason: string | null;
}

export interface CheckoutPaymentOption {
  code: PaymentMethodCode;
  label: string;
  description: string;
  selectable: boolean;
  unavailableReason: string | null;
}

export interface WithdrawalRight {
  regime: "LEY_17250_ART16" | "LEY_20531_ART108";
  days: number;
  dayKind: "HABILES" | "CORRIDOS";
  summary: string;
  details: string[];
  exceptions: string[];
  exceptionsNote: string;
  upcoming: string | null;
  buttonRequired: boolean;
  sources: { label: string; url: string }[];
}

export type DeliveryStatus = "NEEDS_ADDRESS" | "NEEDS_CONFIRMATION" | "COVERED" | "NOT_COVERED" | "OUTSIDE_AREA";

export interface CheckoutQuote {
  version: number;
  demo: boolean;
  canPlaceOrder: boolean;
  placeOrderLabel: string;
  ready: boolean;
  quotedAt: string;
  quoteHash: string;
  currency: string;
  cart: CartQuote;
  store: {
    name: string;
    legalName: string | null;
    published: boolean;
    address: string | null;
    city: string | null;
    region: string | null;
    phone: string | null;
    email: string | null;
    coordinates: { lat: number; lng: number } | null;
    buyerInstructions: string | null;
    cancellationPolicy: string | null;
  };
  operation: { accepting: boolean; modes: Record<FulfillmentMode, CheckoutModeOperation> };
  fulfillment: FulfillmentMode | null;
  pickup: {
    address: string | null;
    hoursToday: { open: string; close: string }[];
    readyInMinutes: number | null;
    instructions: string | null;
  } | null;
  delivery: {
    status: DeliveryStatus;
    neighborhood: { id: string; name: string } | null;
    zone: { id: string; name: string; etaMinMinutes: number | null; etaMaxMinutes: number | null } | null;
    fee: string | null;
    freeShippingFrom: string | null;
    freeShippingApplied: boolean;
    missingForFreeShipping: string | null;
    address: { text: string; apartment: string | null; instructions: string | null; lat: number; lng: number } | null;
  } | null;
  minimum: { amount: string | null; met: boolean; missing: string | null };
  payment: { options: CheckoutPaymentOption[]; selected: PaymentMethodCode | null; selectedLabel: string | null };
  buyer: { valid: boolean; errors: { field: "name" | "phone" | "email"; message: string }[] };
  consent: {
    version: string;
    orderNotice: string;
    whatsapp: string;
    email: string;
    note: string;
    whatsappGranted: boolean;
    emailGranted: boolean;
  };
  notes: string | null;
  totals: { subtotal: string; deliveryFee: string; total: string };
  warnings: CheckoutNotice[];
  blockers: CheckoutNotice[];
  legal: { withdrawal: WithdrawalRight; cancellation: string };
  /** `onlineStamps` (C5.2): las compras online suman sellos en Flikker Pass. */
  loyalty: { offered: boolean; onlineStamps?: boolean };
}

export interface CheckoutAddressResult {
  status: "FOUND" | "NOT_FOUND" | "GEOCODER_UNAVAILABLE" | "INTERSECTION_UNRESOLVED";
  attribution: string | null;
  results: {
    label: string;
    lat: number;
    lng: number;
    precision: "EXACT" | "APPROXIMATE";
    neighborhood: { id: string; name: string } | null;
    needsConfirmation: boolean;
  }[];
}
