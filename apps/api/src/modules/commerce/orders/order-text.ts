import type { CommerceOrder } from '@prisma/client';

/** Textos para el comprador: claros, sin estados internos. */
export const ORDER_STATUS_TEXT: Record<
  CommerceOrder['status'],
  { title: string; detail: string }
> = {
  PENDING_PAYMENT: {
    title: 'Esperando el pago',
    detail: 'Cuando se apruebe el pago, el comercio recibe tu pedido.',
  },
  PENDING_ACCEPTANCE: {
    title: 'Pedido recibido',
    detail:
      'El comercio lo está revisando. Te avisamos acá apenas lo confirme.',
  },
  ACCEPTED: {
    title: 'Pedido aceptado',
    detail: 'El comercio confirmó tu pedido.',
  },
  PREPARING: {
    title: 'Lo están preparando',
    detail: 'Tu pedido está en preparación.',
  },
  READY_FOR_PICKUP: {
    title: 'Listo para retirar',
    detail: 'Ya podés pasar a buscarlo.',
  },
  READY_FOR_DELIVERY: {
    title: 'Listo para salir',
    detail: 'Tu pedido está listo y sale en breve hacia tu dirección.',
  },
  OUT_FOR_DELIVERY: {
    title: 'En camino',
    detail: 'Tu pedido salió y va hacia tu dirección.',
  },
  PICKED_UP: { title: 'Retirado', detail: '¡Gracias por tu compra!' },
  DELIVERED: { title: 'Entregado', detail: '¡Gracias por tu compra!' },
  COMPLETED: { title: 'Pedido terminado', detail: '¡Gracias por tu compra!' },
  REJECTED: {
    title: 'No pudo ser aceptado',
    detail: 'El comercio no pudo tomar tu pedido.',
  },
  CANCELLED: { title: 'Pedido cancelado', detail: 'Este pedido se canceló.' },
  EXPIRED: {
    title: 'No fue confirmado a tiempo',
    detail: 'El comercio no llegó a confirmarlo, así que quedó sin efecto.',
  },
};

/** Estado del pago para el comprador (seguimiento y Mis compras). */
export function orderPaymentText(
  order: Pick<CommerceOrder, 'total' | 'paymentMethod' | 'paymentStatus'>,
) {
  const amount = order.total.toFixed(2);
  const cash = order.paymentMethod !== 'MERCADO_PAGO';
  const how =
    order.paymentMethod === 'CASH_ON_PICKUP'
      ? 'en efectivo al retirar'
      : order.paymentMethod === 'CASH_ON_DELIVERY'
        ? 'en efectivo al recibir'
        : 'con Mercado Pago';
  switch (order.paymentStatus) {
    case 'PAID':
      return {
        status: 'PAID',
        title: 'Pagado',
        detail: `Pagaste ${how}.`,
        amount,
      };
    case 'REFUND_PENDING':
      // Nunca se presenta como devuelto si todavía no lo está.
      return {
        status: 'REFUND_PENDING',
        title: 'Devolución pendiente',
        detail:
          'El comercio tiene que devolverte el dinero. Todavía no está hecha: te avisamos acá cuando la registre.',
        amount,
      };
    case 'REFUNDED':
      return {
        status: 'REFUNDED',
        title: 'Dinero devuelto',
        detail: 'El comercio registró la devolución.',
        amount,
      };
    case 'VOIDED':
      return {
        status: 'VOIDED',
        title: 'Sin cobro',
        detail: 'No se te cobró nada.',
        amount,
      };
    case 'PROCESSING':
      return {
        status: 'PROCESSING',
        title: 'Pago en proceso',
        detail: 'Estamos esperando la confirmación del pago.',
        amount,
      };
    case 'FAILED':
      return {
        status: 'FAILED',
        title: 'El pago no se completó',
        detail: 'No se te cobró nada.',
        amount,
      };
    default:
      return {
        status: 'PENDING',
        title: cash ? `Pagás ${how}` : 'Pago pendiente',
        detail: cash
          ? 'Todavía no se cobró nada.'
          : 'Todavía no se registró el pago.',
        amount,
      };
  }
}
