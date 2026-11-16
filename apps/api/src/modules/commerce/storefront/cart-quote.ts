import { Prisma } from '@prisma/client';
import {
  quoteSelection,
  type LineSnapshot,
  type PricingGroup,
  type PricingProduct,
  type PricingVariant,
} from '../catalog/pricing';

/**
 * C3.1 — Cotización del carrito. El carrito vive en el navegador; acá solo
 * se recalcula: cada línea pasa por `quoteSelection()` (las mismas reglas que
 * el detalle del producto y que el checkout de C3.3) y el stock se controla
 * SUMANDO las líneas que usan el mismo producto o variante.
 *
 * No escribe nada, no reserva stock y no crea pedidos. Los precios que pueda
 * tener el navegador no se leen: el request solo trae qué se eligió.
 */

export const CART_MAX_LINES = 30;
export const CART_MAX_UNITS = 200;

export interface CartLineInput {
  /** Identificador de la línea en el navegador (se devuelve tal cual). */
  key?: string;
  productId: string;
  variantId?: string | null;
  optionIds?: string[];
  quantity: number;
}

export type CartProduct = PricingProduct & {
  slug: string;
  variants: PricingVariant[];
  groups: PricingGroup[];
};

export type CartLineStatus = 'OK' | 'INVALID' | 'UNAVAILABLE' | 'REMOVED';

export interface CartLineQuote {
  key: string;
  productId: string;
  /** Null si el producto ya no se vende en esta tienda. */
  slug: string | null;
  status: CartLineStatus;
  name: string | null;
  variantName: string | null;
  options: { groupName: string; name: string; priceDelta: string }[];
  quantity: number;
  /** Null si el producto ya no existe (no hay precio que mostrar). */
  unitPrice: string | null;
  total: string | null;
  currency: string;
  errors: { code: string; message: string }[];
  /**
   * Solo uso interno (C3.3, pedido): el `LineSnapshot` completo y el artículo
   * cuyo stock consume la línea (null = sin control de stock). La API pública
   * los quita antes de responder.
   */
  snapshot?: LineSnapshot;
  stock?: { productId: string; variantId: string | null } | null;
}

export interface CartQuote {
  currency: string;
  lines: CartLineQuote[];
  /** Suma de las líneas `OK` (Decimal, como texto). */
  subtotal: string;
  /** Unidades de las líneas `OK`. */
  itemCount: number;
  /** Carrito no vacío y todas las líneas `OK`. */
  valid: boolean;
  limits: { maxLines: number; maxUnits: number; maxPerLine: number };
}

/** Clave canónica: misma combinación = misma línea (adicionales ordenados). */
export function cartLineKey(
  productId: string,
  variantId: string | null | undefined,
  optionIds: string[] | undefined,
): string {
  const options = [...new Set(optionIds ?? [])].sort().join(',');
  return `${productId}:${variantId ?? '-'}:${options}`;
}

// Faltan elecciones o la selección no es válida: hay que editar la línea.
const INVALID_CODES = new Set([
  'VARIANT_REQUIRED',
  'VARIANT_NOT_EXPECTED',
  'VARIANT_NOT_FOUND',
  'OPTION_NOT_FOUND',
  'OPTION_DUPLICATED',
  'GROUP_MIN',
  'GROUP_MAX',
  'INVALID_QUANTITY',
]);

/** Mensajes sin nombres internos de ejes (igual criterio que la cotización pública). */
const PUBLIC_MESSAGES: Record<string, string> = {
  VARIANT_REQUIRED: 'Falta elegir una opción.',
  VARIANT_NOT_FOUND: 'La opción elegida ya no existe. Elegí otra.',
  OPTION_NOT_FOUND: 'Un adicional elegido ya no existe. Revisá tu selección.',
  PRODUCT_UNAVAILABLE: 'Este producto no está disponible ahora.',
};

export function quoteCart(
  lines: CartLineInput[],
  products: Map<string, CartProduct>,
  currency: string,
  now = new Date(),
  opts: { internal?: boolean } = {},
): CartQuote {
  const quoted: CartLineQuote[] = lines.map((line, index) => {
    const key = line.key ?? String(index);
    const product = products.get(line.productId);
    if (!product) {
      return {
        key,
        productId: line.productId,
        slug: null,
        status: 'REMOVED',
        name: null,
        variantName: null,
        options: [],
        quantity: line.quantity,
        unitPrice: null,
        total: null,
        currency,
        errors: [
          {
            code: 'PRODUCT_REMOVED',
            message: 'Este producto ya no está a la venta.',
          },
        ],
      };
    }
    const q = quoteSelection(
      product,
      product.variants,
      product.groups,
      {
        variantId: line.variantId ?? null,
        optionIds: line.optionIds ?? [],
        quantity: line.quantity,
      },
      now,
    );
    const errors: CartLineQuote['errors'] = q.errors.map((e) => ({
      code: e.code,
      message: PUBLIC_MESSAGES[e.code] ?? e.message,
    }));
    let status: CartLineStatus = 'OK';
    if (q.errors.some((e) => INVALID_CODES.has(e.code))) status = 'INVALID';
    else if (!q.available) status = 'UNAVAILABLE';
    if (status === 'OK' && q.currency !== currency) {
      status = 'INVALID';
      errors.push({
        code: 'CURRENCY_MISMATCH',
        message: 'Este producto tiene otra moneda.',
      });
    }
    return {
      key,
      productId: product.id,
      slug: product.slug,
      status,
      name: q.snapshot.productName,
      variantName: q.snapshot.variant?.name ?? null,
      options: q.snapshot.options.map((o) => ({
        groupName: o.groupName,
        name: o.name,
        priceDelta: o.priceDelta,
      })),
      quantity: q.quantity,
      unitPrice: q.unitPrice,
      total: q.total,
      currency: q.currency,
      errors,
      ...(opts.internal ? { snapshot: q.snapshot, stock: null } : {}),
    };
  });

  // Stock compartido: dos líneas del mismo café con adicionales distintos
  // consumen el mismo stock. Sin decir cuántas unidades quedan.
  const demand = new Map<string, { stock: number; lines: CartLineQuote[] }>();
  for (const line of quoted) {
    if (line.status !== 'OK') continue;
    const product = products.get(line.productId)!;
    const input = lines[quoted.indexOf(line)];
    let stockKey: string | null = null;
    let stock = 0;
    if (product.hasVariants) {
      const v = product.variants.find((x) => x.id === input.variantId);
      if (v?.trackStock) {
        stockKey = `v:${v.id}`;
        stock = v.stockQuantity ?? 0;
      }
    } else if (product.trackStock) {
      stockKey = `p:${product.id}`;
      stock = product.stockQuantity ?? 0;
    }
    if (!stockKey) continue;
    if (opts.internal) {
      line.stock = {
        productId: product.id,
        variantId: stockKey.startsWith('v:') ? (input.variantId ?? null) : null,
      };
    }
    const entry = demand.get(stockKey) ?? { stock, lines: [] };
    entry.lines.push(line);
    demand.set(stockKey, entry);
  }
  for (const { stock, lines: group } of demand.values()) {
    const wanted = group.reduce((sum, l) => sum + l.quantity, 0);
    if (wanted <= stock) continue;
    for (const line of group) {
      line.status = 'UNAVAILABLE';
      line.errors.push({
        code: 'INSUFFICIENT_STOCK',
        message:
          group.length > 1
            ? 'No hay unidades suficientes para todo lo que elegiste de este producto. Probá con menos.'
            : 'No hay unidades suficientes para esa cantidad. Probá con menos.',
      });
    }
  }

  const ok = quoted.filter((l) => l.status === 'OK');
  const subtotal = ok.reduce(
    (sum, l) => sum.plus(new Prisma.Decimal(l.total!)),
    new Prisma.Decimal(0),
  );
  return {
    currency,
    lines: quoted,
    subtotal: subtotal.toFixed(2),
    itemCount: ok.reduce((n, l) => n + l.quantity, 0),
    valid: quoted.length > 0 && ok.length === quoted.length,
    limits: {
      maxLines: CART_MAX_LINES,
      maxUnits: CART_MAX_UNITS,
      maxPerLine: 99,
    },
  };
}
