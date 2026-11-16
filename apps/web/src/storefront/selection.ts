import type { StorefrontModifierGroup, StorefrontProductDetail } from "./contract";

/**
 * Estado de lo que el visitante va eligiendo en un producto. Solo guía la
 * interacción (no deja pasar el máximo, avisa qué falta); quien decide si la
 * selección es válida y cuánto cuesta es el backend (`quoteSelection`).
 */
export interface SelectionState {
  variantId: string | null;
  /** groupId → optionIds elegidos, en orden de elección. */
  options: Record<string, string[]>;
}

export const emptySelection = (): SelectionState => ({ variantId: null, options: {} });

/** Selección única (radio) cuando el grupo admite como mucho una opción. */
export function isSingle(group: Pick<StorefrontModifierGroup, "multiple" | "maxSelect">): boolean {
  return !group.multiple || group.maxSelect <= 1;
}

export function toggleOption(
  state: SelectionState,
  group: StorefrontModifierGroup,
  optionId: string,
): SelectionState {
  const option = group.options.find((o) => o.id === optionId);
  if (!option || !option.available) return state;
  const current = state.options[group.id] ?? [];
  let next: string[];
  if (current.includes(optionId)) {
    // En un obligatorio de una sola opción, tocar la elegida no la quita.
    next = isSingle(group) && group.minSelect >= 1 ? current : current.filter((id) => id !== optionId);
  } else if (isSingle(group)) {
    next = [optionId];
  } else if (current.length >= group.maxSelect) {
    return state;
  } else {
    next = [...current, optionId];
  }
  return { ...state, options: { ...state.options, [group.id]: next } };
}

export function selectVariant(state: SelectionState, product: StorefrontProductDetail, variantId: string): SelectionState {
  const v = product.variants.find((x) => x.id === variantId);
  if (!v || !v.available) return state;
  return { ...state, variantId };
}

/** Para la cotización: ids en el orden de los grupos. */
export function selectedOptionIds(state: SelectionState, product: StorefrontProductDetail): string[] {
  return product.modifierGroups.flatMap((g) => state.options[g.id] ?? []);
}

export function atMax(state: SelectionState, group: StorefrontModifierGroup): boolean {
  return !isSingle(group) && (state.options[group.id]?.length ?? 0) >= group.maxSelect;
}

/** Lo que falta para completar, en lenguaje de quien compra. */
export function missingSteps(state: SelectionState, product: StorefrontProductDetail): string[] {
  const missing: string[] = [];
  if (product.hasVariants && !state.variantId) {
    missing.push(product.variantAxis ? `Elegí ${product.variantAxis.toLowerCase()}` : "Elegí una opción");
  }
  for (const g of product.modifierGroups) {
    const count = state.options[g.id]?.length ?? 0;
    if (count < g.minSelect) {
      const left = g.minSelect - count;
      missing.push(
        g.minSelect === 1
          ? `Elegí ${g.name.toLowerCase()}`
          : `${g.name}: elegí ${left} ${left === 1 ? "opción más" : "opciones más"}`,
      );
    }
  }
  return missing;
}
