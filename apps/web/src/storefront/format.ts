import type {
  StorefrontCategory,
  StorefrontProductCard,
  StorefrontStore,
  Weekday,
  WeeklyHours,
} from "./contract";

/**
 * Formato para mostrar. Los importes llegan como texto exacto desde la API
 * ("220.70") y acá solo se presentan: el cálculo (totales, adicionales,
 * disponibilidad) lo hace siempre el backend con `quoteSelection()`.
 */

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(currency: string, decimals: boolean) {
  const key = `${currency}:${decimals}`;
  let f = formatters.get(key);
  if (!f) {
    try {
      f = new Intl.NumberFormat("es-UY", {
        style: "currency",
        currency,
        minimumFractionDigits: decimals ? 2 : 0,
        maximumFractionDigits: 2,
      });
    } catch {
      f = new Intl.NumberFormat("es-UY", {
        minimumFractionDigits: decimals ? 2 : 0,
        maximumFractionDigits: 2,
      });
    }
    formatters.set(key, f);
  }
  return f;
}

/** "220.70" → "$ 220,70"; "120.00" → "$ 120" (sin decimales vacíos). */
export function formatMoney(amount: string, currency: string): string {
  if (!/^-?\d+(\.\d{1,2})?$/.test(amount)) return amount;
  const [, cents = ""] = amount.split(".");
  const hasCents = /[1-9]/.test(cents);
  // Solo presentación: el texto exacto ya viene redondeado por la API.
  return formatter(currency, hasCents).format(Number(amount));
}

/** Precio de una tarjeta: "$ 120" o "$ 100 – $ 160" (variantes). */
export function priceLabel(p: Pick<StorefrontProductCard, "price" | "priceTo" | "currency" | "hasVariants">): string {
  if (p.priceTo) return `${formatMoney(p.price, p.currency)} – ${formatMoney(p.priceTo, p.currency)}`;
  return formatMoney(p.price, p.currency);
}

export function deltaLabel(delta: string, currency: string): string | null {
  if (!/[1-9]/.test(delta)) return null;
  return `+ ${formatMoney(delta, currency)}`;
}

/** Minúsculas, sin tildes ni espacios repetidos: para buscar. */
export function searchKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Filtra por texto (nombre o descripción, todas las palabras) y categoría. */
export function filterProducts(
  products: StorefrontProductCard[],
  query: string,
  categoryId: string | null,
): StorefrontProductCard[] {
  const words = searchKey(query).split(" ").filter(Boolean);
  return products.filter((p) => {
    if (categoryId && p.categoryId !== categoryId) return false;
    if (words.length === 0) return true;
    const haystack = searchKey(`${p.name} ${p.description ?? ""}`);
    return words.every((w) => haystack.includes(w));
  });
}

export interface CatalogSection {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  products: StorefrontProductCard[];
}

/** Secciones en el orden de las categorías; lo que no tiene categoría va al final. */
export function catalogSections(
  categories: StorefrontCategory[],
  products: StorefrontProductCard[],
): CatalogSection[] {
  const sections: CatalogSection[] = categories
    .map((c) => ({ ...c, products: products.filter((p) => p.categoryId === c.id) }))
    .filter((s) => s.products.length > 0);
  const known = new Set(categories.map((c) => c.id));
  const rest = products.filter((p) => !p.categoryId || !known.has(p.categoryId));
  if (rest.length) {
    sections.push({
      id: "otros",
      slug: "otros",
      name: sections.length ? "Más productos" : "Productos",
      description: null,
      products: rest,
    });
  }
  return sections;
}

export const WEEKDAY_ORDER: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const WEEKDAY_LABEL: Record<Weekday, string> = {
  mon: "Lunes",
  tue: "Martes",
  wed: "Miércoles",
  thu: "Jueves",
  fri: "Viernes",
  sat: "Sábado",
  sun: "Domingo",
};

/** Una fila por día, en orden. "Cerrado" si no hay intervalos. */
export function hoursRows(hours: WeeklyHours): { day: Weekday; label: string; text: string }[] {
  return WEEKDAY_ORDER.map((day) => {
    const intervals = hours[day] ?? [];
    return {
      day,
      label: WEEKDAY_LABEL[day],
      text: intervals.length ? intervals.map((i) => `${i.open} – ${i.close}`).join(" · ") : "Cerrado",
    };
  });
}

/** "2026-11-20" → "viernes 20 de noviembre". */
export function closedDateLabel(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return new Intl.DateTimeFormat("es-UY", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(d);
}

export function fulfillmentLabels(store: StorefrontStore): string[] {
  const labels: string[] = [];
  if (store.fulfillment.pickup) labels.push("Retiro en el local");
  if (store.fulfillment.delivery) labels.push("Envío a domicilio");
  return labels;
}

/** "Envíos desde $ 90" con la tarifa más baja de las zonas. */
export function deliveryFromLabel(store: StorefrontStore): string | null {
  const fees = store.fulfillment.zones.map((z) => z.fee).filter((f) => /^\d+(\.\d+)?$/.test(f));
  if (!fees.length) return null;
  const min = fees.reduce((a, b) => (Number(a) <= Number(b) ? a : b));
  return /[1-9]/.test(min) ? `Envíos desde ${formatMoney(min, store.currency)}` : "Envío sin costo en algunas zonas";
}

export function etaLabel(min: number | null, max: number | null): string | null {
  if (min && max) return min === max ? `${min} min` : `${min}–${max} min`;
  if (min) return `desde ${min} min`;
  if (max) return `hasta ${max} min`;
  return null;
}

export function addressLine(store: StorefrontStore): string | null {
  const parts = [store.location.address, store.location.city].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

/** Link a un mapa externo, solo con el pin confirmado por el dueño. */
export function mapsUrl(store: StorefrontStore): string | null {
  const c = store.location.coordinates;
  if (!c) return null;
  return `https://www.google.com/maps/search/?api=1&query=${c.lat},${c.lng}`;
}

/** Teléfono para `tel:` (solo dígitos y +). */
export function telHref(phone: string): string | null {
  const digits = phone.replace(/[^\d+]/g, "");
  return digits.length >= 6 ? `tel:${digits}` : null;
}
