/**
 * Reglas puras de presentación del catálogo (C2.2). El backend valida todo
 * de nuevo; esto solo da feedback inmediato y textos consistentes.
 */

export type ProductStatus = "DRAFT" | "ACTIVE" | "INACTIVE" | "ARCHIVED";
export type Availability = "DRAFT" | "INACTIVE" | "ARCHIVED" | "SOLD_OUT" | "AVAILABLE";

export interface CatalogCategory {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  visible: boolean;
  archived: boolean;
  position: number;
  version: number;
  productCount?: number;
  imageUrl?: string | null;
  imageMediaId?: string | null;
}

export interface CatalogProduct {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  price: string;
  compareAtPrice: string | null;
  currency: string;
  status: ProductStatus;
  availability: Availability;
  soldOutToday: boolean;
  soldOutUntil: string | null;
  trackStock: boolean;
  stockQuantity: number | null;
  category: { id: string; name: string; visible: boolean; archived: boolean } | null;
  position: number;
  version: number;
  archived: boolean;
  canDelete: boolean;
  thumbnailUrl?: string | null;
  photoCount?: number;
}

export interface MediaItem {
  id: string;
  status: "PENDING" | "PROCESSING" | "READY" | "REJECTED";
  position: number;
  urls: Partial<Record<"thumb" | "sm" | "md" | "lg", string>> | null;
  rejectionReason: string | null;
}

export interface ProductDetail extends CatalogProduct {
  photos: MediaItem[];
  maxPhotos: number;
}

export interface ProductPage {
  items: CatalogProduct[];
  total: number;
  page: number;
  pageSize: number;
  limits: { maxProducts: number; maxPhotos: number };
}

/** Mismo criterio que el backend: hasta 8 enteros y 2 decimales, coma o punto. */
export function normalizePrice(input: string): string | null {
  const text = input.trim().replace(",", ".");
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(text)) return null;
  const [whole, decimals = ""] = text.split(".");
  const normalized = `${String(Number(whole))}.${decimals.padEnd(2, "0")}`;
  if (Number(whole) > 10_000_000 || (Number(whole) === 10_000_000 && Number(decimals) > 0)) return null;
  return normalized;
}

/** "1234.50" → "$ 1.234,50" (UYU) sin pasar por float. */
export function formatMoney(amount: string, currency: string): string {
  const [whole, decimals = "00"] = amount.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const symbol = CURRENCY_SYMBOL[currency] ?? `${currency} `;
  const cents = decimals === "00" ? "" : `,${decimals.padEnd(2, "0")}`;
  return `${symbol}${grouped}${cents}`;
}

const CURRENCY_SYMBOL: Record<string, string> = {
  UYU: "$ ",
  USD: "US$ ",
  ARS: "$ ",
  BRL: "R$ ",
  PYG: "₲ ",
  CLP: "$ ",
};

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

export function availabilityBadge(a: Availability): { label: string; tone: Tone } {
  switch (a) {
    case "AVAILABLE":
      return { label: "A la venta", tone: "success" };
    case "SOLD_OUT":
      return { label: "Agotado", tone: "warning" };
    case "INACTIVE":
      return { label: "Pausado", tone: "neutral" };
    case "DRAFT":
      return { label: "Borrador", tone: "info" };
    case "ARCHIVED":
      return { label: "Archivado", tone: "neutral" };
  }
}

export interface ProductDraft {
  name: string;
  description: string;
  price: string;
  compareAtPrice: string;
  categoryId: string;
  trackStock: boolean;
  stockQuantity: string;
}

export type DraftErrors = Partial<Record<keyof ProductDraft, string>>;

export function validateDraft(d: ProductDraft): DraftErrors {
  const errors: DraftErrors = {};
  const name = d.name.trim();
  if (!name) errors.name = "Poné un nombre.";
  else if (name.length > 120) errors.name = "Hasta 120 caracteres.";
  if (d.description.trim().length > 2000) errors.description = "Hasta 2000 caracteres.";
  const price = normalizePrice(d.price);
  if (!d.price.trim()) errors.price = "Poné un precio.";
  else if (price === null) errors.price = "Usá solo números, con hasta 2 decimales (ej. 350 o 350,50).";
  if (d.compareAtPrice.trim()) {
    const before = normalizePrice(d.compareAtPrice);
    if (before === null) errors.compareAtPrice = "Usá solo números, con hasta 2 decimales.";
    else if (price !== null && Number(before) <= Number(price))
      errors.compareAtPrice = "Tiene que ser mayor que el precio actual.";
  }
  if (d.trackStock) {
    const q = d.stockQuantity.trim();
    if (!/^\d{1,7}$/.test(q) || Number(q) > 1_000_000) errors.stockQuantity = "Un número entero entre 0 y 1.000.000.";
  }
  return errors;
}

/** Cuerpo para la API: importes como texto canónico, nunca como número. */
export function draftToPayload(d: ProductDraft) {
  return {
    name: d.name.trim(),
    description: d.description.trim() || null,
    price: normalizePrice(d.price) ?? d.price,
    compareAtPrice: d.compareAtPrice.trim() ? (normalizePrice(d.compareAtPrice) ?? d.compareAtPrice) : null,
    categoryId: d.categoryId || null,
    trackStock: d.trackStock,
    stockQuantity: d.trackStock ? Number(d.stockQuantity.trim()) : null,
  };
}

export function productToDraft(p: CatalogProduct): ProductDraft {
  return {
    name: p.name,
    description: p.description ?? "",
    price: p.price.replace(".", ","),
    compareAtPrice: p.compareAtPrice ? p.compareAtPrice.replace(".", ",") : "",
    categoryId: p.category && !p.category.archived ? p.category.id : "",
    trackStock: p.trackStock,
    stockQuantity: p.stockQuantity === null ? "" : String(p.stockQuantity),
  };
}

export const EMPTY_DRAFT: ProductDraft = {
  name: "",
  description: "",
  price: "",
  compareAtPrice: "",
  categoryId: "",
  trackStock: false,
  stockQuantity: "",
};

/** Mueve un elemento (orden de fotos o productos) sin mutar la lista. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export const ACCEPTED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

/** Validación previa de un archivo (el backend revisa los bytes reales igual). */
export function photoProblem(file: { type: string; size: number }, maxBytes: number): string | null {
  if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) return "Solo fotos JPG, PNG o WebP.";
  if (file.size > maxBytes) return `La foto pesa más de ${Math.round(maxBytes / 1024 / 1024)} MB.`;
  if (file.size === 0) return "El archivo está vacío.";
  return null;
}
