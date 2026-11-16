/**
 * C3.4 — Textos de los emails transaccionales al comprador. Solo informan el
 * pedido (nunca marketing) y siempre llevan el enlace privado de seguimiento.
 * Sin datos de otros compradores ni información administrativa.
 */

export type MailTemplate =
  | 'ORDER_CONFIRMATION'
  | 'ORDER_ACCEPTED'
  | 'ORDER_REJECTED'
  | 'ORDER_READY'
  | 'ORDER_OUT_FOR_DELIVERY'
  | 'ORDER_CANCELLED'
  | 'ORDER_EXPIRED'
  | 'REFUND_UPDATE'
  | 'REQUEST_RECEIPT'
  | 'REQUEST_RESPONSE'
  | 'TRACKING_LINK';

/** Qué evento del outbox produce qué email al comprador. */
export function templateForEvent(type: string): MailTemplate | null {
  switch (type) {
    case 'order_created':
      return 'ORDER_CONFIRMATION';
    case 'order_accepted':
      return 'ORDER_ACCEPTED';
    case 'order_rejected':
      return 'ORDER_REJECTED';
    case 'order_ready':
      return 'ORDER_READY';
    case 'order_out_for_delivery':
      return 'ORDER_OUT_FOR_DELIVERY';
    case 'order_cancelled':
      return 'ORDER_CANCELLED';
    case 'order_expired':
      return 'ORDER_EXPIRED';
    case 'refund_required':
    case 'refund_completed':
      return 'REFUND_UPDATE';
    case 'request_opened':
      return 'REQUEST_RECEIPT';
    case 'request_decided':
      return 'REQUEST_RESPONSE';
    default:
      return null;
  }
}

export interface MailContext {
  storeName: string;
  storePhone: string | null;
  number: number;
  total: string;
  currency: string;
  fulfillment: 'PICKUP' | 'DELIVERY';
  trackingUrl: string;
  paymentStatus: string;
  /** Solicitudes: tipo, comprobante y decisión. */
  request?: {
    type: string;
    receiptNumber: string;
    decision?: string | null;
  } | null;
}

const REQUEST_LABEL: Record<string, string> = {
  CANCELLATION: 'cancelación',
  RETURN: 'devolución',
  WITHDRAWAL: 'arrepentimiento',
  DELIVERY_ISSUE: 'problema con la entrega',
};

const money = (v: string, c: string) =>
  `${c === 'UYU' ? '$' : c} ${Number(v).toLocaleString('es-UY', { maximumFractionDigits: 2 })}`;

function body(
  t: MailTemplate,
  c: MailContext,
  event?: { type: string },
): { subject: string; lines: string[] } {
  const n = `#${c.number}`;
  const req = c.request
    ? (REQUEST_LABEL[c.request.type] ?? 'solicitud')
    : 'solicitud';
  switch (t) {
    case 'ORDER_CONFIRMATION':
      return {
        subject: `Recibimos tu pedido ${n} en ${c.storeName}`,
        lines: [
          `${c.storeName} recibió tu pedido ${n} por ${money(c.total, c.currency)}.`,
          'Te avisamos cuando lo confirme.',
        ],
      };
    case 'ORDER_ACCEPTED':
      return {
        subject: `Tu pedido ${n} fue aceptado`,
        lines: [`${c.storeName} aceptó tu pedido y lo está preparando.`],
      };
    case 'ORDER_REJECTED':
      return {
        subject: `Tu pedido ${n} no pudo ser aceptado`,
        lines: [
          `${c.storeName} no pudo aceptar tu pedido.`,
          c.paymentStatus === 'REFUND_PENDING'
            ? 'Como ya estaba cobrado, el comercio tiene que devolverte el dinero. Te avisamos cuando lo registre.'
            : 'No se te cobró nada.',
        ],
      };
    case 'ORDER_READY':
      return {
        subject: `Tu pedido ${n} está listo para retirar`,
        lines: [`Ya podés pasar a retirar tu pedido por ${c.storeName}.`],
      };
    case 'ORDER_OUT_FOR_DELIVERY':
      return {
        subject: `Tu pedido ${n} va en camino`,
        lines: [`Tu pedido salió de ${c.storeName} y va hacia tu dirección.`],
      };
    case 'ORDER_CANCELLED':
      return {
        subject: `Tu pedido ${n} fue cancelado`,
        lines: [
          'Tu pedido fue cancelado.',
          c.paymentStatus === 'REFUND_PENDING'
            ? 'Como ya estaba cobrado, el comercio tiene que devolverte el dinero. Te avisamos cuando lo registre.'
            : 'No se te cobró nada.',
        ],
      };
    case 'ORDER_EXPIRED':
      return {
        subject: `Tu pedido ${n} no fue confirmado`,
        lines: [
          `${c.storeName} no llegó a confirmar tu pedido a tiempo, así que quedó sin efecto. No se te cobró nada.`,
        ],
      };
    case 'REFUND_UPDATE':
      return event?.type === 'refund_completed'
        ? {
            subject: `Devolución de tu pedido ${n}`,
            lines: [
              `${c.storeName} registró que te devolvió ${money(c.total, c.currency)}.`,
            ],
          }
        : {
            subject: `Devolución pendiente de tu pedido ${n}`,
            lines: [
              `${c.storeName} tiene que devolverte ${money(c.total, c.currency)}. Todavía no está hecha: te avisamos cuando la registre.`,
            ],
          };
    case 'REQUEST_RECEIPT':
      return {
        subject: `Recibimos tu solicitud de ${req} (${c.request?.receiptNumber ?? ''})`,
        lines: [
          `Tu solicitud de ${req} para el pedido ${n} quedó registrada con el comprobante ${c.request?.receiptNumber ?? ''}.`,
          `${c.storeName} te va a responder. Guardá este número.`,
        ],
      };
    case 'REQUEST_RESPONSE':
      return {
        subject: `Respuesta a tu solicitud ${c.request?.receiptNumber ?? ''}`,
        lines: [
          c.request?.decision === 'ACCEPT'
            ? `${c.storeName} aceptó tu solicitud de ${req}.`
            : `${c.storeName} respondió tu solicitud de ${req}. Mirá el detalle en el seguimiento.`,
        ],
      };
    case 'TRACKING_LINK':
      return {
        subject: `Tu enlace para seguir el pedido ${n}`,
        lines: [
          'Pediste un enlace nuevo para seguir tu pedido. El anterior ya no funciona.',
        ],
      };
  }
}

const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (ch) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        ch
      ]!,
  );

export function renderMail(
  t: MailTemplate,
  c: MailContext,
  event?: { type: string },
) {
  const { subject, lines } = body(t, c, event);
  const footer = [
    `Seguí tu pedido: ${c.trackingUrl}`,
    c.storePhone ? `¿Dudas? Escribile a ${c.storeName}: ${c.storePhone}` : null,
    'Este es un aviso de tu pedido. No es publicidad.',
  ].filter(Boolean) as string[];
  const text = [...lines, '', ...footer].join('\n');
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#1a1714">
${lines.map((l) => `<p>${escape(l)}</p>`).join('\n')}
<p><a href="${escape(c.trackingUrl)}" style="color:#1F6F5C;font-weight:600">Ver mi pedido</a></p>
${c.storePhone ? `<p style="color:#5e574f;font-size:13px">¿Dudas? ${escape(c.storeName)}: ${escape(c.storePhone)}</p>` : ''}
<p style="color:#8a8279;font-size:12px">Este es un aviso de tu pedido. No es publicidad.</p>
</div>`;
  return { subject, text, html };
}
