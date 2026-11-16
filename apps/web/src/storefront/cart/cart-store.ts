import type { CartQuote } from "../contract";

/**
 * C3.1 — Carrito en el navegador. Solo guarda QUÉ se eligió y, para avisar
 * cambios, el nombre y el precio que la persona vio. Nunca datos personales
 * (ni nombre, ni teléfono, ni dirección) y nunca se usa para cobrar: el total
 * siempre lo calcula el backend (`/cart/quote`).
 *
 * Una clave por tienda y por modo (`cartScope` viene de la API): la vista
 * previa del dueño y la tienda pública no comparten carrito, ni dos tiendas.
 */

export const CART_VERSION = 1;
export const CART_MAX_LINES = 30;
export const CART_MAX_UNITS = 200;
export const CART_MAX_PER_LINE = 99;
/** Un carrito sin tocar por 14 días se descarta. */
export const CART_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export interface CartLine {
  key: string;
  productId: string;
  slug: string;
  variantId: string | null;
  optionIds: string[];
  quantity: number;
  /** Lo que la persona vio al agregar (o al aceptar precios nuevos). Solo para avisar cambios. */
  seen: { name: string; unitPrice: string; currency: string };
  addedAt: number;
}

export interface CartState {
  v: typeof CART_VERSION;
  lines: CartLine[];
  updatedAt: number;
}

export type CartError = "MAX_LINES" | "MAX_UNITS";

export const emptyCart = (now = Date.now()): CartState => ({ v: CART_VERSION, lines: [], updatedAt: now });

export const storageKey = (scope: string) => `flk-cart:v${CART_VERSION}:${scope}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,118}[a-z0-9])?$/;
const MONEY = /^-?\d{1,10}\.\d{2}$/;

/** Misma clave que la API (`cartLineKey`): adicionales sin repetir y ordenados. */
export function lineKey(productId: string, variantId: string | null, optionIds: string[]): string {
  return `${productId}:${variantId ?? "-"}:${[...new Set(optionIds)].sort().join(",")}`;
}

/** Lee el carrito guardado. Lo que no tenga la forma esperada se descarta (nunca rompe la tienda). */
export function parseCart(raw: string | null, now = Date.now()): CartState {
  if (!raw) return emptyCart(now);
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return emptyCart(now);
  }
  const d = data as Partial<CartState> | null;
  if (!d || d.v !== CART_VERSION || !Array.isArray(d.lines) || typeof d.updatedAt !== "number") return emptyCart(now);
  if (now - d.updatedAt > CART_TTL_MS) return emptyCart(now);
  const lines: CartLine[] = [];
  const seenKeys = new Set<string>();
  for (const l of d.lines as Partial<CartLine>[]) {
    if (!l || typeof l !== "object") continue;
    const optionIds = Array.isArray(l.optionIds) ? l.optionIds.filter((x): x is string => typeof x === "string" && UUID.test(x)) : [];
    const variantId = typeof l.variantId === "string" && UUID.test(l.variantId) ? l.variantId : null;
    if (typeof l.productId !== "string" || !UUID.test(l.productId)) continue;
    if (typeof l.slug !== "string" || !SLUG.test(l.slug)) continue;
    const quantity = Number(l.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) continue;
    const seen = l.seen;
    if (!seen || typeof seen.name !== "string" || typeof seen.unitPrice !== "string" || !MONEY.test(seen.unitPrice)) continue;
    const key = lineKey(l.productId, variantId, optionIds);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    lines.push({
      key,
      productId: l.productId,
      slug: l.slug,
      variantId,
      optionIds: [...new Set(optionIds)],
      quantity: Math.min(quantity, CART_MAX_PER_LINE),
      seen: { name: seen.name.slice(0, 160), unitPrice: seen.unitPrice, currency: String(seen.currency ?? "").slice(0, 3) },
      addedAt: typeof l.addedAt === "number" ? l.addedAt : now,
    });
    if (lines.length >= CART_MAX_LINES) break;
  }
  return { v: CART_VERSION, lines, updatedAt: d.updatedAt };
}

/** Lo que se guarda: exactamente estos campos (un test controla que no haya datos personales). */
export function serializeCart(state: CartState): string {
  return JSON.stringify({
    v: CART_VERSION,
    updatedAt: state.updatedAt,
    lines: state.lines.map((l) => ({
      key: l.key,
      productId: l.productId,
      slug: l.slug,
      variantId: l.variantId,
      optionIds: l.optionIds,
      quantity: l.quantity,
      seen: { name: l.seen.name, unitPrice: l.seen.unitPrice, currency: l.seen.currency },
      addedAt: l.addedAt,
    })),
  });
}

export const totalUnits = (state: CartState) => state.lines.reduce((n, l) => n + l.quantity, 0);

export interface NewLine {
  productId: string;
  slug: string;
  variantId: string | null;
  optionIds: string[];
  quantity: number;
  seen: CartLine["seen"];
}

/** Agregar: la misma combinación suma cantidad (hasta 99); otra combinación es otra línea. */
export function addLine(state: CartState, input: NewLine, now = Date.now()): { state: CartState; error?: CartError } {
  const key = lineKey(input.productId, input.variantId, input.optionIds);
  const existing = state.lines.find((l) => l.key === key);
  const units = totalUnits(state);
  if (!existing && state.lines.length >= CART_MAX_LINES) return { state, error: "MAX_LINES" };
  const wanted = Math.max(1, Math.floor(input.quantity));
  const room = CART_MAX_UNITS - units;
  if (room <= 0) return { state, error: "MAX_UNITS" };
  if (existing) {
    const quantity = Math.min(CART_MAX_PER_LINE, existing.quantity + Math.min(wanted, room));
    const lines = state.lines.map((l) => (l.key === key ? { ...l, quantity, seen: input.seen } : l));
    return { state: { ...state, lines, updatedAt: now }, error: quantity - existing.quantity < wanted ? "MAX_UNITS" : undefined };
  }
  const quantity = Math.min(CART_MAX_PER_LINE, wanted, room);
  const line: CartLine = {
    key,
    productId: input.productId,
    slug: input.slug,
    variantId: input.variantId,
    optionIds: [...new Set(input.optionIds)],
    quantity,
    seen: input.seen,
    addedAt: now,
  };
  return { state: { ...state, lines: [...state.lines, line], updatedAt: now }, error: quantity < wanted ? "MAX_UNITS" : undefined };
}

/** Cambiar la cantidad (1–99, sin pasar el total de unidades). */
export function setQuantity(state: CartState, key: string, quantity: number, now = Date.now()): { state: CartState; error?: CartError } {
  const line = state.lines.find((l) => l.key === key);
  if (!line) return { state };
  const others = totalUnits(state) - line.quantity;
  const wanted = Math.min(CART_MAX_PER_LINE, Math.max(1, Math.floor(quantity)));
  const next = Math.min(wanted, CART_MAX_UNITS - others);
  if (next < 1) return { state, error: "MAX_UNITS" };
  return {
    state: { ...state, lines: state.lines.map((l) => (l.key === key ? { ...l, quantity: next } : l)), updatedAt: now },
    error: next < wanted ? "MAX_UNITS" : undefined,
  };
}

export function removeLine(state: CartState, key: string, now = Date.now()): CartState {
  return { ...state, lines: state.lines.filter((l) => l.key !== key), updatedAt: now };
}

/** Editar una línea (otra variante o adicionales): si queda igual a otra, se unen. */
export function replaceLine(state: CartState, oldKey: string, input: NewLine, now = Date.now()) {
  const old = state.lines.find((l) => l.key === oldKey);
  const without = removeLine(state, oldKey, now);
  const result = addLine(without, input, now);
  if (!result.error || !old) return result;
  // No entró (límites): se deja como estaba.
  return { state, error: result.error };
}

export const clearCart = (now = Date.now()): CartState => emptyCart(now);

/** Centavos exactos desde "123.45" (nunca floats). */
export function toCents(amount: string): bigint {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (!m) return BigInt(0);
  const cents = BigInt(m[2]) * BigInt(100) + BigInt((m[3] ?? "0").padEnd(2, "0"));
  return m[1] ? -cents : cents;
}

export interface PriceChange {
  key: string;
  name: string;
  from: string;
  to: string;
  currency: string;
  direction: "up" | "down";
}

/** Qué precios cambiaron desde que la persona los vio. */
export function priceChanges(state: CartState, quote: CartQuote | null): PriceChange[] {
  if (!quote) return [];
  const byKey = new Map(quote.lines.map((l) => [l.key, l]));
  const changes: PriceChange[] = [];
  for (const line of state.lines) {
    const q = byKey.get(line.key);
    if (!q || q.unitPrice === null || q.status === "REMOVED") continue;
    const from = toCents(line.seen.unitPrice);
    const to = toCents(q.unitPrice);
    if (from === to) continue;
    changes.push({
      key: line.key,
      name: q.name ?? line.seen.name,
      from: line.seen.unitPrice,
      to: q.unitPrice,
      currency: q.currency,
      direction: to > from ? "up" : "down",
    });
  }
  return changes;
}

/** "Aceptar precios nuevos": lo visto pasa a ser el precio y el nombre actuales. */
export function acceptPrices(state: CartState, quote: CartQuote, now = Date.now()): CartState {
  const byKey = new Map(quote.lines.map((l) => [l.key, l]));
  return {
    ...state,
    updatedAt: now,
    lines: state.lines.map((l) => {
      const q = byKey.get(l.key);
      if (!q || q.unitPrice === null || !q.name) return l;
      return { ...l, seen: { name: q.name, unitPrice: q.unitPrice, currency: q.currency } };
    }),
  };
}

/**
 * Lo que viaja a `/cart/quote`: solo la selección. La clave es la posición
 * (corta); la respuesta vuelve en el mismo orden y `withLineKeys` le pone las
 * claves del carrito.
 */
export function quotePayload(state: CartState) {
  return {
    lines: state.lines.map((l, i) => ({
      key: String(i),
      productId: l.productId,
      variantId: l.variantId,
      optionIds: l.optionIds,
      quantity: l.quantity,
    })),
  };
}

/** La respuesta trae las líneas en el orden enviado: se les pone la clave del carrito. */
export function withLineKeys(state: CartState, quote: CartQuote): CartQuote | null {
  if (quote.lines.length !== state.lines.length) return null;
  return { ...quote, lines: quote.lines.map((l, i) => ({ ...l, key: state.lines[i].key })) };
}

/** Firma de lo que se cotizó: si cambió el carrito, la cotización quedó vieja. */
export const quoteSignature = (state: CartState) => JSON.stringify(quotePayload(state).lines);

/** ¿Se puede seguir? Cotización fresca, todas las líneas OK y sin subas de precio sin aceptar. */
export function canContinue(state: CartState, quote: CartQuote | null, fresh: boolean): boolean {
  if (!quote || !fresh || state.lines.length === 0) return false;
  if (!quote.valid || quote.lines.length !== state.lines.length) return false;
  return !priceChanges(state, quote).some((c) => c.direction === "up");
}
