import { CommerceStatus } from '@prisma/client';

/**
 * Reglas puras de estado de Flikker Commerce.
 *
 * Tres ejes que no se mezclan:
 *   - Entitlement (qué permite el plan): `PlansService#getCommerceEntitlement`.
 *   - Habilitación del módulo: cualquier estado distinto de DISABLED.
 *   - Publicación: ACTIVE / PAUSED. En C1 no se puede llegar: todavía no hay
 *     catálogo, pedidos ni pagos, así que una tienda nunca puede quedar
 *     aceptando pedidos.
 */

export const COMMERCE_SETUP_STEPS = 6;

export interface StatusSnapshot {
  status: CommerceStatus;
  statusBeforeDisable: CommerceStatus | null;
}

export function isModuleEnabled(status: CommerceStatus): boolean {
  return status !== CommerceStatus.DISABLED;
}

export function isPublished(status: CommerceStatus): boolean {
  return status === CommerceStatus.ACTIVE || status === CommerceStatus.PAUSED;
}

/**
 * Al activar el módulo. Retoma donde quedó: una tienda ya configurada vuelve
 * configurada, nunca publicada (si alguna vez estuvo publicada, vuelve en
 * pausa para que el dueño decida). Idempotente: si ya estaba activo no cambia.
 */
export function statusOnEnable(store: StatusSnapshot): CommerceStatus {
  if (store.status !== CommerceStatus.DISABLED) return store.status;
  switch (store.statusBeforeDisable) {
    case CommerceStatus.CONFIGURED_UNPUBLISHED:
      return CommerceStatus.CONFIGURED_UNPUBLISHED;
    case CommerceStatus.ACTIVE:
    case CommerceStatus.PAUSED:
      return CommerceStatus.PAUSED;
    default:
      return CommerceStatus.SETUP_IN_PROGRESS;
  }
}

/**
 * Al desactivar. Recuerda el estado previo para retomar; no borra datos.
 * Idempotente: desactivar dos veces no pisa el estado recordado.
 */
export function statusOnDisable(store: StatusSnapshot): StatusSnapshot {
  if (store.status === CommerceStatus.DISABLED) return store;
  return {
    status: CommerceStatus.DISABLED,
    statusBeforeDisable: store.status,
  };
}

export type PublicationBlocker =
  | 'MODULE_DISABLED'
  | 'SETUP_INCOMPLETE'
  | 'SALES_NOT_AVAILABLE'
  | 'PAYMENT_METHOD_NOT_CONNECTED';

export const PUBLICATION_BLOCKER_MESSAGES: Record<PublicationBlocker, string> =
  {
    MODULE_DISABLED: 'Flikker Commerce está desactivado.',
    SETUP_INCOMPLETE: 'Todavía falta completar la configuración de la tienda.',
    SALES_NOT_AVAILABLE:
      'La venta online (productos, carrito y pedidos) todavía no está disponible.',
    PAYMENT_METHOD_NOT_CONNECTED:
      'No hay un método de pago conectado y verificado.',
  };

/**
 * Qué impide publicar. En C1 siempre hay al menos dos bloqueos: no existe la
 * venta online ni un medio de pago verificado. Así ningún camino (pantalla,
 * API, reintento) puede dejar una tienda aceptando pedidos.
 */
export function publicationBlockers(
  status: CommerceStatus,
): PublicationBlocker[] {
  const blockers: PublicationBlocker[] = [];
  if (status === CommerceStatus.DISABLED) blockers.push('MODULE_DISABLED');
  if (status === CommerceStatus.SETUP_IN_PROGRESS)
    blockers.push('SETUP_INCOMPLETE');
  blockers.push('SALES_NOT_AVAILABLE', 'PAYMENT_METHOD_NOT_CONNECTED');
  return blockers;
}
