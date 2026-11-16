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
}

export const productHref = (links: StorefrontLinks, slug: string) => `${links.productBase}/${encodeURIComponent(slug)}`;

export const quoteHref = (links: StorefrontLinks, slug: string) =>
  links.quoteTemplate.replace("{slug}", encodeURIComponent(slug));

export function brandSrc(links: StorefrontLinks, kind: "logo" | "cover", image: BrandImage | null): string | null {
  if (!image) return null;
  if ("url" in image) return image.url;
  return links.brandBase ? `${links.brandBase}/${kind}?v=${encodeURIComponent(image.version)}` : null;
}
