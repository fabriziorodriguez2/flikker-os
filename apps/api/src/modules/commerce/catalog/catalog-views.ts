import type {
  CommerceModifierGroup,
  CommerceModifierOption,
  CommerceProductVariant,
} from '@prisma/client';
import { moneyString } from './catalog-rules';
import {
  groupIssue,
  isAvailableNow,
  ruleLabel,
  type PricingGroup,
} from './pricing';

/** Variante para el panel: importes como texto, disponibilidad ya resuelta. */
export function variantView(v: CommerceProductVariant, now = new Date()) {
  const soldOutToday = Boolean(v.soldOutUntil && v.soldOutUntil > now);
  return {
    id: v.id,
    name: v.name,
    price: moneyString(v.price)!,
    sku: v.sku,
    enabled: v.enabled,
    soldOutToday,
    trackStock: v.trackStock,
    stockQuantity: v.trackStock ? v.stockQuantity : null,
    available: isAvailableNow(v, now),
    position: v.position,
    version: v.version,
    archived: Boolean(v.archivedAt),
  };
}

export function optionView(o: CommerceModifierOption, now = new Date()) {
  return {
    id: o.id,
    name: o.name,
    priceDelta: moneyString(o.priceDelta)!,
    enabled: o.enabled,
    soldOutToday: Boolean(o.soldOutUntil && o.soldOutUntil > now),
    available: isAvailableNow(o, now),
    position: o.position,
  };
}

export function modifierGroupView(
  g: CommerceModifierGroup & { options: CommerceModifierOption[] },
  now = new Date(),
) {
  const options = g.options
    .filter((o) => !o.archivedAt)
    .sort((a, b) => a.position - b.position);
  return {
    id: g.id,
    name: g.name,
    description: g.description,
    multiple: g.multiple,
    minSelect: g.minSelect,
    maxSelect: g.maxSelect,
    required: g.minSelect > 0,
    rule: ruleLabel(g),
    position: g.position,
    version: g.version,
    archived: Boolean(g.archivedAt),
    options: options.map((o) => optionView(o, now)),
    issue: groupIssue({ ...g, options } as unknown as PricingGroup, now),
  };
}
