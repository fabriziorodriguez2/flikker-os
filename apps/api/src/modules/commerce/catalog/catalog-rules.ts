import { CommerceProductStatus, Prisma } from '@prisma/client';

/**
 * Reglas puras del catálogo (C2.2). Montos SIEMPRE como string decimal o
 * Prisma.Decimal: nunca se opera con floats.
 */

export const MAX_PRICE = '10000000.00';

/**
 * Acepta "1234", "1234.5", "1234,50" o un número con hasta 2 decimales y
 * devuelve el string canónico "1234.50". Rechaza negativos, notación
 * científica, más de 2 decimales y montos fuera de rango.
 */
export function parseMoney(input: unknown): string | null {
  let text: string;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    text = String(input);
  } else if (typeof input === 'string') {
    text = input.trim().replace(',', '.');
  } else {
    return null;
  }
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(text)) return null;
  const value = new Prisma.Decimal(text);
  if (value.isNegative() || value.greaterThan(MAX_PRICE)) return null;
  return value.toFixed(2);
}

export function moneyString(value: Prisma.Decimal | null): string | null {
  return value === null ? null : value.toFixed(2);
}

/** "Hamburguesa Clásica Ñ" → "hamburguesa-clasica-n". */
export function slugify(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return base || 'producto';
}

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;

/** El primer slug libre: base, base-2, base-3… (`taken` = los ya usados). */
export function uniqueSlug(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${base.slice(0, 55)}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base.slice(0, 50)}-${Date.now()}`;
}

export type Availability =
  | 'DRAFT'
  | 'INACTIVE'
  | 'ARCHIVED'
  | 'SOLD_OUT'
  | 'AVAILABLE';

/**
 * Lo que importa para venderlo hoy (el estado efectivo). Con variantes, el
 * stock del producto principal no cuenta: hace falta al menos una variante
 * disponible. Un grupo obligatorio imposible de completar también lo agota.
 */
export function availabilityOf(
  p: {
    status: CommerceProductStatus;
    soldOutUntil: Date | null;
    trackStock: boolean;
    stockQuantity: number | null;
    hasVariants?: boolean;
  },
  now = new Date(),
  context: { anyVariantAvailable?: boolean; blockedByGroup?: boolean } = {},
): Availability {
  if (p.status === CommerceProductStatus.ARCHIVED) return 'ARCHIVED';
  if (p.status === CommerceProductStatus.DRAFT) return 'DRAFT';
  if (p.status === CommerceProductStatus.INACTIVE) return 'INACTIVE';
  if (p.soldOutUntil && p.soldOutUntil > now) return 'SOLD_OUT';
  if (p.hasVariants) {
    if (context.anyVariantAvailable === false) return 'SOLD_OUT';
  } else if (p.trackStock && (p.stockQuantity ?? 0) <= 0) {
    return 'SOLD_OUT';
  }
  if (context.blockedByGroup) return 'SOLD_OUT';
  return 'AVAILABLE';
}

/** Variante vendible ahora (para filtros en la base). */
export function availableVariantWhere(
  now: Date,
): Prisma.CommerceProductVariantWhereInput {
  return {
    archivedAt: null,
    enabled: true,
    OR: [{ soldOutUntil: null }, { soldOutUntil: { lte: now } }],
    AND: [{ OR: [{ trackStock: false }, { stockQuantity: { gt: 0 } }] }],
  };
}

/**
 * Próxima medianoche en la zona horaria de la tienda ("Agotado hoy" vence
 * solo, sin que nadie tenga que acordarse de volver a activarlo).
 */
export function endOfLocalDay(now: Date, timeZone: string): Date {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  const localAsUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  const offsetMs = localAsUtc - Math.floor(now.getTime() / 1000) * 1000;
  const nextMidnightLocalAsUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day) + 1,
  );
  return new Date(nextMidnightLocalAsUtc - offsetMs);
}

/**
 * Qué productos podrá ver el público (C2.4). Se define acá, junto al
 * catálogo, para que el filtro sea uno solo: activo, no archivado y sin
 * categoría o con una categoría visible y no archivada. Además de esto, la
 * tienda tiene que estar publicada (lo controla C2.4).
 */
export function publicProductWhere(
  storeId: string,
): Prisma.CommerceProductWhereInput {
  return {
    storeId,
    status: CommerceProductStatus.ACTIVE,
    archivedAt: null,
    OR: [
      { categoryId: null },
      { category: { visible: true, archivedAt: null } },
    ],
  };
}

export interface CatalogLimits {
  maxProductsPerStore: number;
  maxCategoriesPerStore: number;
  maxPhotosPerProduct: number;
  maxVariantsPerProduct: number;
  maxGroupsPerProduct: number;
  maxOptionsPerGroup: number;
  maxGroupsPerStore: number;
}

function int(value: string | undefined, fallback: number) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function catalogLimitsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): CatalogLimits {
  return {
    maxProductsPerStore: int(env.COMMERCE_MAX_PRODUCTS_PER_STORE, 1000),
    maxCategoriesPerStore: int(env.COMMERCE_MAX_CATEGORIES_PER_STORE, 100),
    // El pedido de producto fija 8; configurable hacia abajo si hace falta.
    maxPhotosPerProduct: Math.min(
      int(env.COMMERCE_MAX_PHOTOS_PER_PRODUCT, 8),
      8,
    ),
    maxVariantsPerProduct: int(env.COMMERCE_MAX_VARIANTS_PER_PRODUCT, 20),
    maxGroupsPerProduct: int(env.COMMERCE_MAX_MODIFIER_GROUPS_PER_PRODUCT, 10),
    maxOptionsPerGroup: int(env.COMMERCE_MAX_OPTIONS_PER_GROUP, 30),
    maxGroupsPerStore: int(env.COMMERCE_MAX_MODIFIER_GROUPS_PER_STORE, 200),
  };
}

export const CATALOG_LIMITS = Symbol('COMMERCE_CATALOG_LIMITS');
