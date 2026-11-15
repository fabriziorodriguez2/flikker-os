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
  /** C2.3 */
  hasVariants?: boolean;
  variantCount?: number;
  priceFrom?: string | null;
  priceTo?: string | null;
  modifierGroupCount?: number;
  issues?: string[];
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
  variantAxis?: { id: string; name: string } | null;
  variants?: Variant[];
  modifierGroups?: ModifierGroup[];
  limits?: { maxVariants: number; maxGroups: number; maxOptions: number };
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

// ── C2.3: variantes y adicionales ─────────────────────────────────────

export interface Variant {
  id: string;
  name: string;
  price: string;
  sku: string | null;
  enabled: boolean;
  soldOutToday: boolean;
  trackStock: boolean;
  stockQuantity: number | null;
  available: boolean;
  position: number;
  version: number;
  archived: boolean;
}

export interface ModifierOption {
  id: string;
  name: string;
  priceDelta: string;
  enabled: boolean;
  soldOutToday: boolean;
  available: boolean;
  position: number;
}

export interface ModifierGroup {
  id: string;
  name: string;
  description: string | null;
  multiple: boolean;
  minSelect: number;
  maxSelect: number;
  required: boolean;
  rule: string;
  position: number;
  version: number;
  archived: boolean;
  options: ModifierOption[];
  issue: string | null;
  usedByCount?: number;
  usedBy?: { id: string; name: string; status: ProductStatus }[];
}

export interface GroupImpact {
  sensitive: boolean;
  changes: string[];
  affectedProducts: { id: string; name: string; status: string }[];
  requiresConfirmation: boolean;
}

export interface QuoteError {
  code: string;
  message: string;
  groupId?: string;
  optionId?: string;
}

export interface Quote {
  ok: boolean;
  complete: boolean;
  available: boolean;
  currency: string;
  basePrice: string;
  optionsTotal: string;
  unitPrice: string;
  total: string;
  errors: QuoteError[];
}

/** "$ 100" o "$ 100 – $ 160" (con variantes). */
export function priceLabel(p: Pick<CatalogProduct, "price" | "currency" | "hasVariants" | "priceFrom" | "priceTo">): string {
  if (p.hasVariants && p.priceFrom) {
    if (!p.priceTo || p.priceTo === p.priceFrom) return formatMoney(p.priceFrom, p.currency);
    return `${formatMoney(p.priceFrom, p.currency)} – ${formatMoney(p.priceTo, p.currency)}`;
  }
  return formatMoney(p.price, p.currency);
}

/** Mismo texto que el backend para las reglas de un grupo. */
export function ruleLabel(g: { minSelect: number; maxSelect: number }): string {
  if (g.minSelect === g.maxSelect) return g.minSelect === 1 ? "Elegí 1" : `Elegí ${g.minSelect}`;
  if (g.minSelect === 0) return g.maxSelect === 1 ? "Opcional, hasta 1" : `Opcional, hasta ${g.maxSelect}`;
  return `Elegí entre ${g.minSelect} y ${g.maxSelect}`;
}

export interface GroupDraftOption {
  key: string;
  id?: string;
  name: string;
  priceDelta: string;
  enabled: boolean;
}

export interface GroupDraft {
  name: string;
  description: string;
  multiple: boolean;
  minSelect: number;
  maxSelect: number;
  options: GroupDraftOption[];
}

/** Validación previa de un grupo (el backend valida lo mismo al guardar). */
export function groupDraftProblem(d: GroupDraft): string | null {
  if (!d.name.trim()) return "Poné un nombre al grupo.";
  const options = d.options.filter((o) => o.name.trim() || o.priceDelta.trim());
  if (options.length === 0) return "Agregá al menos una opción.";
  for (const o of options) {
    if (!o.name.trim()) return "Hay una opción sin nombre.";
    if (normalizePrice(o.priceDelta || "0") === null) return `El precio de "${o.name}" no es válido (0 o más, hasta 2 decimales).`;
  }
  const keys = options.map((o) => o.name.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, ""));
  if (new Set(keys).size !== keys.length) return "Hay dos opciones con el mismo nombre.";
  if (!Number.isInteger(d.minSelect) || !Number.isInteger(d.maxSelect) || d.minSelect < 0) return "Mínimo y máximo tienen que ser enteros.";
  if (!d.multiple && d.maxSelect !== 1) return "Con selección única se elige como máximo 1.";
  if (d.maxSelect < 1) return "El máximo tiene que ser al menos 1.";
  if (d.minSelect > d.maxSelect) return "El mínimo no puede ser mayor que el máximo.";
  if (d.maxSelect > options.length) return `El máximo (${d.maxSelect}) no puede superar la cantidad de opciones (${options.length}).`;
  return null;
}

export function groupToDraft(g: ModifierGroup): GroupDraft {
  return {
    name: g.name,
    description: g.description ?? "",
    multiple: g.multiple,
    minSelect: g.minSelect,
    maxSelect: g.maxSelect,
    options: g.options.map((o) => ({
      key: o.id,
      id: o.id,
      name: o.name,
      priceDelta: o.priceDelta === "0.00" ? "0" : o.priceDelta.replace(".", ","),
      enabled: o.enabled,
    })),
  };
}

export function draftToGroupPayload(d: GroupDraft) {
  return {
    name: d.name.trim(),
    description: d.description.trim() || null,
    multiple: d.multiple,
    minSelect: d.minSelect,
    maxSelect: d.multiple ? d.maxSelect : 1,
    options: d.options
      .filter((o) => o.name.trim() || o.priceDelta.trim())
      .map((o) => ({
        ...(o.id ? { id: o.id } : {}),
        name: o.name.trim(),
        priceDelta: normalizePrice(o.priceDelta || "0") ?? o.priceDelta,
        enabled: o.enabled,
      })),
  };
}

/**
 * Selección en la vista previa: elegir o soltar una opción respetando el
 * máximo (en selección única, elegir otra reemplaza la anterior).
 */
export function toggleOption(
  selected: string[],
  group: Pick<ModifierGroup, "maxSelect" | "options">,
  optionId: string,
): string[] {
  const groupIds = new Set(group.options.map((o) => o.id));
  if (selected.includes(optionId)) return selected.filter((id) => id !== optionId);
  const inGroup = selected.filter((id) => groupIds.has(id));
  if (group.maxSelect === 1) return [...selected.filter((id) => !groupIds.has(id)), optionId];
  if (inGroup.length >= group.maxSelect) return selected;
  return [...selected, optionId];
}

export const AXIS_SUGGESTIONS = ["Tamaño", "Talle", "Presentación", "Sabor"];
