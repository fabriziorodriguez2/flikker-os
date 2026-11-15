import { CommerceProductStatus, Prisma } from '@prisma/client';

/**
 * C2.3 — Cálculo de precio de una selección (producto + variante +
 * adicionales). Puro y determinístico: mismo catálogo y misma selección →
 * mismo resultado. Todo con Prisma.Decimal; nunca floats.
 *
 * Lo usa la vista previa del panel y lo va a usar el checkout de C3, que
 * guarda `snapshot` en el pedido (nunca relee el catálogo después).
 */

type Money = Prisma.Decimal | string;

export interface StockLike {
  enabled?: boolean;
  soldOutUntil: Date | null;
  trackStock?: boolean;
  stockQuantity?: number | null;
  archivedAt?: Date | null;
}

export interface PricingVariant extends StockLike {
  id: string;
  name: string;
  price: Money;
  sku?: string | null;
  position?: number;
}

export interface PricingOption extends StockLike {
  id: string;
  name: string;
  priceDelta: Money;
  position?: number;
}

export interface PricingGroup {
  id: string;
  name: string;
  multiple: boolean;
  minSelect: number;
  maxSelect: number;
  archivedAt: Date | null;
  options: PricingOption[];
}

export interface PricingProduct {
  id: string;
  name: string;
  status: CommerceProductStatus;
  archivedAt: Date | null;
  hasVariants: boolean;
  price: Money;
  currency: string;
  soldOutUntil: Date | null;
  trackStock: boolean;
  stockQuantity: number | null;
}

export interface Selection {
  variantId?: string | null;
  optionIds?: string[];
  quantity?: number;
}

export type SelectionErrorCode =
  | 'PRODUCT_UNAVAILABLE'
  | 'VARIANT_REQUIRED'
  | 'VARIANT_NOT_EXPECTED'
  | 'VARIANT_NOT_FOUND'
  | 'VARIANT_UNAVAILABLE'
  | 'OPTION_NOT_FOUND'
  | 'OPTION_DUPLICATED'
  | 'OPTION_UNAVAILABLE'
  | 'GROUP_MIN'
  | 'GROUP_MAX'
  | 'GROUP_IMPOSSIBLE'
  | 'INVALID_QUANTITY';

export interface SelectionError {
  code: SelectionErrorCode;
  message: string;
  groupId?: string;
  optionId?: string;
}

export interface LineSnapshot {
  productId: string;
  productName: string;
  currency: string;
  variant: {
    id: string;
    name: string;
    price: string;
    sku: string | null;
  } | null;
  options: {
    groupId: string;
    groupName: string;
    optionId: string;
    name: string;
    priceDelta: string;
  }[];
  basePrice: string;
  optionsTotal: string;
  unitPrice: string;
  quantity: number;
  total: string;
}

export interface QuoteResult {
  /** Selección completa y vendible ahora. */
  ok: boolean;
  /** Cumple las reglas (variante elegida, mínimos y máximos), sin mirar stock. */
  complete: boolean;
  /** Todo lo elegido se puede vender ahora. */
  available: boolean;
  currency: string;
  basePrice: string;
  optionsTotal: string;
  unitPrice: string;
  quantity: number;
  total: string;
  errors: SelectionError[];
  snapshot: LineSnapshot;
}

const dec = (m: Money) => new Prisma.Decimal(m);

/** Disponible ahora: ofrecido, no archivado, no "agotado hoy", con stock si se controla. */
export function isAvailableNow(x: StockLike, now: Date): boolean {
  if (x.archivedAt) return false;
  if (x.enabled === false) return false;
  if (x.soldOutUntil && x.soldOutUntil > now) return false;
  if (x.trackStock && (x.stockQuantity ?? 0) <= 0) return false;
  return true;
}

/** Grupos que cuentan: los no archivados, con sus opciones no archivadas. */
export function liveGroups(groups: PricingGroup[]): PricingGroup[] {
  return groups
    .filter((g) => !g.archivedAt)
    .map((g) => ({ ...g, options: g.options.filter((o) => !o.archivedAt) }));
}

/**
 * Problemas de un grupo que el dueño tiene que ver: si con las opciones
 * disponibles hoy no se llega al mínimo, nadie puede completar el producto.
 */
export function groupIssue(group: PricingGroup, now: Date): string | null {
  const available = group.options.filter(
    (o) => !o.archivedAt && isAvailableNow(o, now),
  ).length;
  if (group.minSelect > available) {
    return available === 0
      ? `"${group.name}" es obligatorio y no tiene opciones disponibles: el producto no se puede pedir.`
      : `"${group.name}" pide elegir ${group.minSelect} y hay solo ${available} disponibles: el producto no se puede pedir.`;
  }
  return null;
}

export function ruleLabel(g: { minSelect: number; maxSelect: number }): string {
  if (g.minSelect === g.maxSelect)
    return g.minSelect === 1 ? 'Elegí 1' : `Elegí ${g.minSelect}`;
  if (g.minSelect === 0)
    return g.maxSelect === 1
      ? 'Opcional, hasta 1'
      : `Opcional, hasta ${g.maxSelect}`;
  return `Elegí entre ${g.minSelect} y ${g.maxSelect}`;
}

export function quoteSelection(
  product: PricingProduct,
  variants: PricingVariant[],
  groups: PricingGroup[],
  selection: Selection,
  now = new Date(),
): QuoteResult {
  const errors: SelectionError[] = [];
  let available = true;
  let complete = true;

  const quantity = selection.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    errors.push({
      code: 'INVALID_QUANTITY',
      message: 'La cantidad tiene que ser entre 1 y 99.',
    });
    complete = false;
  }

  const productSellable =
    product.status === CommerceProductStatus.ACTIVE &&
    !product.archivedAt &&
    !(product.soldOutUntil && product.soldOutUntil > now) &&
    (product.hasVariants ||
      !(product.trackStock && (product.stockQuantity ?? 0) <= 0));
  if (!productSellable) {
    available = false;
    errors.push({
      code: 'PRODUCT_UNAVAILABLE',
      message: 'El producto no está disponible ahora.',
    });
  }

  // ── Variante ──
  let base = dec(product.price);
  let chosenVariant: PricingVariant | null = null;
  if (product.hasVariants) {
    const live = variants.filter((v) => !v.archivedAt);
    if (!selection.variantId) {
      complete = false;
      errors.push({
        code: 'VARIANT_REQUIRED',
        message: 'Elegí una opción de la variante.',
      });
      // Para mostrar algo coherente mientras falta elegir: el precio más bajo.
      const cheapest = live.reduce<PricingVariant | null>(
        (min, v) => (!min || dec(v.price).lessThan(dec(min.price)) ? v : min),
        null,
      );
      if (cheapest) base = dec(cheapest.price);
    } else {
      chosenVariant = live.find((v) => v.id === selection.variantId) ?? null;
      if (!chosenVariant) {
        complete = false;
        errors.push({
          code: 'VARIANT_NOT_FOUND',
          message: 'Esa variante ya no existe.',
        });
      } else {
        base = dec(chosenVariant.price);
        if (!isAvailableNow(chosenVariant, now)) {
          available = false;
          errors.push({
            code: 'VARIANT_UNAVAILABLE',
            message: `"${chosenVariant.name}" está agotado.`,
          });
        }
      }
    }
  } else if (selection.variantId) {
    complete = false;
    errors.push({
      code: 'VARIANT_NOT_EXPECTED',
      message: 'Este producto no tiene variantes.',
    });
  }

  // ── Adicionales ──
  const active = liveGroups(groups);
  const byOption = new Map<
    string,
    { group: PricingGroup; option: PricingOption }
  >();
  for (const g of active)
    for (const o of g.options) byOption.set(o.id, { group: g, option: o });

  const seen = new Set<string>();
  const chosen: { group: PricingGroup; option: PricingOption }[] = [];
  for (const id of selection.optionIds ?? []) {
    if (seen.has(id)) {
      complete = false;
      errors.push({
        code: 'OPTION_DUPLICATED',
        message: 'Una opción se eligió dos veces.',
        optionId: id,
      });
      continue;
    }
    seen.add(id);
    const hit = byOption.get(id);
    if (!hit) {
      complete = false;
      errors.push({
        code: 'OPTION_NOT_FOUND',
        message: 'Una opción elegida ya no existe.',
        optionId: id,
      });
      continue;
    }
    if (!isAvailableNow(hit.option, now)) {
      available = false;
      errors.push({
        code: 'OPTION_UNAVAILABLE',
        message: `"${hit.option.name}" está agotado.`,
        groupId: hit.group.id,
        optionId: id,
      });
    }
    chosen.push(hit);
  }

  for (const g of active) {
    const count = chosen.filter((c) => c.group.id === g.id).length;
    const issue = groupIssue(g, now);
    if (issue) {
      available = false;
      errors.push({ code: 'GROUP_IMPOSSIBLE', message: issue, groupId: g.id });
    }
    if (count < g.minSelect) {
      complete = false;
      const missing = g.minSelect - count;
      errors.push({
        code: 'GROUP_MIN',
        message:
          g.minSelect === 1 && g.maxSelect === 1
            ? `Elegí una opción en "${g.name}".`
            : `Elegí ${missing} más en "${g.name}".`,
        groupId: g.id,
      });
    }
    if (count > g.maxSelect) {
      complete = false;
      errors.push({
        code: 'GROUP_MAX',
        message: `En "${g.name}" se pueden elegir hasta ${g.maxSelect}.`,
        groupId: g.id,
      });
    }
  }

  // Orden estable en el snapshot: el de los grupos y opciones del producto.
  const groupOrder = new Map(active.map((g, i) => [g.id, i]));
  const optionOrder = new Map(
    active.flatMap((g) => g.options.map((o, i) => [o.id, i] as const)),
  );
  chosen.sort(
    (a, b) =>
      groupOrder.get(a.group.id)! - groupOrder.get(b.group.id)! ||
      optionOrder.get(a.option.id)! - optionOrder.get(b.option.id)!,
  );

  const optionsTotal = chosen.reduce(
    (sum, c) => sum.plus(dec(c.option.priceDelta)),
    new Prisma.Decimal(0),
  );
  const unit = base.plus(optionsTotal);
  const safeQty =
    Number.isInteger(quantity) && quantity >= 1 && quantity <= 99
      ? quantity
      : 1;
  const total = unit.times(safeQty);

  const snapshot: LineSnapshot = {
    productId: product.id,
    productName: product.name,
    currency: product.currency,
    variant: chosenVariant
      ? {
          id: chosenVariant.id,
          name: chosenVariant.name,
          price: dec(chosenVariant.price).toFixed(2),
          sku: chosenVariant.sku ?? null,
        }
      : null,
    options: chosen.map((c) => ({
      groupId: c.group.id,
      groupName: c.group.name,
      optionId: c.option.id,
      name: c.option.name,
      priceDelta: dec(c.option.priceDelta).toFixed(2),
    })),
    basePrice: base.toFixed(2),
    optionsTotal: optionsTotal.toFixed(2),
    unitPrice: unit.toFixed(2),
    quantity: safeQty,
    total: total.toFixed(2),
  };

  return {
    ok: complete && available,
    complete,
    available,
    currency: product.currency,
    basePrice: snapshot.basePrice,
    optionsTotal: snapshot.optionsTotal,
    unitPrice: snapshot.unitPrice,
    quantity: safeQty,
    total: snapshot.total,
    errors,
    snapshot,
  };
}

/**
 * Validación de la configuración de un grupo (al guardarlo). Devuelve el
 * primer problema, o null.
 */
export function groupConfigProblem(g: {
  multiple: boolean;
  minSelect: number;
  maxSelect: number;
  optionCount: number;
}): string | null {
  const ints = [g.minSelect, g.maxSelect].every(
    (n) => Number.isInteger(n) && n >= 0,
  );
  if (!ints)
    return 'El mínimo y el máximo tienen que ser números enteros, 0 o más.';
  if (g.optionCount < 1) return 'Agregá al menos una opción.';
  if (!g.multiple && g.maxSelect !== 1)
    return 'Con selección única se elige como máximo 1.';
  if (g.maxSelect < 1) return 'El máximo tiene que ser al menos 1.';
  if (g.minSelect > g.maxSelect)
    return 'El mínimo no puede ser mayor que el máximo.';
  if (g.maxSelect > g.optionCount)
    return `El máximo (${g.maxSelect}) no puede superar la cantidad de opciones (${g.optionCount}).`;
  return null;
}

/** "Grande ", "grande" y "GRANDE" son la misma variante u opción. */
export function nameKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}
