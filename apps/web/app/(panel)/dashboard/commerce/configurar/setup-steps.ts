import { COMMERCE_SETUP_STEPS, type CommerceView } from "../commerce-view";

/**
 * Navegación del onboarding de Commerce. Si la tienda solo hace retiro, el
 * paso de zonas no aplica: se saltea al avanzar y al volver.
 */

export const STEP_TITLES = [
  "Identidad",
  "Entregas",
  "Barrios de reparto",
  "Horarios",
  "Pagos",
  "Resumen",
] as const;

export function stepApplies(step: number, deliveryEnabled: boolean): boolean {
  return step !== 3 || deliveryEnabled;
}

export function nextStep(step: number, deliveryEnabled: boolean): number {
  let next = step + 1;
  while (next <= COMMERCE_SETUP_STEPS && !stepApplies(next, deliveryEnabled)) next++;
  return Math.min(next, COMMERCE_SETUP_STEPS);
}

export function previousStep(step: number, deliveryEnabled: boolean): number {
  let prev = step - 1;
  while (prev >= 1 && !stepApplies(prev, deliveryEnabled)) prev--;
  return Math.max(prev, 1);
}

/**
 * Dónde arranca el dueño: en el último paso guardado mientras configura; si
 * ya estaba configurada y vino a editar un dato puntual, en ese paso.
 */
export function initialStep(view: Pick<CommerceView, "status" | "setupStep" | "store">, requested: number | null): number {
  const delivery = view.store?.deliveryEnabled ?? false;
  const furthest = view.status === "SETUP_IN_PROGRESS" ? view.setupStep : COMMERCE_SETUP_STEPS;
  const wanted = requested && requested >= 1 && requested <= furthest ? requested : furthest;
  return stepApplies(wanted, delivery) ? wanted : nextStep(wanted, delivery);
}

/** Pasos a los que se puede saltar desde el indicador de progreso. */
export function canJumpTo(step: number, furthest: number, deliveryEnabled: boolean): boolean {
  return step <= furthest && stepApplies(step, deliveryEnabled);
}
