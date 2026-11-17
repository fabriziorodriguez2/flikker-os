import {
  trackingAvailable,
  trackingSecret,
  trackingToken,
  trackingTokenHash,
  isTrackingTokenShape,
} from '../orders/tracking-token';
import { SimulatedMailer } from './commerce-mailer';
import { renderMail, templateForEvent } from './commerce-mail-templates';
import { backoffSeconds } from './order-outbox.processor';
import { trackingUrl } from './order-notifications.sender';

describe('enlace de seguimiento', () => {
  it('se deriva del secreto: mismo pedido y versión, mismo token; otra versión, otro', () => {
    const a = trackingToken('o-1', 1, 'x'.repeat(40));
    expect(trackingToken('o-1', 1, 'x'.repeat(40))).toBe(a);
    expect(trackingToken('o-1', 2, 'x'.repeat(40))).not.toBe(a);
    expect(trackingToken('o-1', 1, 'y'.repeat(40))).not.toBe(a);
    expect(isTrackingTokenShape(a)).toBe(true);
    expect(trackingTokenHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(trackingTokenHash(a)).not.toContain(a);
  });

  it('en producción exige un secreto propio; sin él, el seguimiento queda apagado (no rompe la API)', () => {
    expect(trackingAvailable({ NODE_ENV: 'production' })).toBe(false);
    expect(
      trackingAvailable({
        NODE_ENV: 'production',
        COMMERCE_TRACKING_SECRET: 'corta',
      }),
    ).toBe(false);
    expect(trackingAvailable({ NODE_ENV: 'development' })).toBe(true);
    expect(() => trackingSecret({ NODE_ENV: 'production' })).toThrow(
      /TRACKING_UNAVAILABLE/,
    );
    expect(
      trackingSecret({
        NODE_ENV: 'production',
        COMMERCE_TRACKING_SECRET: 's'.repeat(32),
      }),
    ).toBe('s'.repeat(32));
    expect(trackingSecret({ NODE_ENV: 'test' })).toMatch(/^[0-9a-f]{64}$/);
  });

  it('la URL va a la tienda del comercio', () => {
    expect(trackingUrl('cafe', 'TOKEN', {})).toBe(
      'https://cafe.flikker.uy/pedido/TOKEN',
    );
    expect(
      trackingUrl('cafe', 'TOKEN', {
        COMMERCE_TRACKING_BASE_URL: 'http://localhost:3100/tienda/',
      }),
    ).toBe('http://localhost:3100/tienda/cafe/pedido/TOKEN');
  });
});

describe('avisos', () => {
  it('reintentos con espera creciente y tope de una hora', () => {
    expect([1, 2, 3, 4].map(backoffSeconds)).toEqual([15, 30, 60, 120]);
    expect(backoffSeconds(20)).toBe(3600);
  });

  it('qué evento produce qué email (nada para estados internos)', () => {
    expect(templateForEvent('order_created')).toBe('ORDER_CONFIRMATION');
    expect(templateForEvent('order_ready')).toBe('ORDER_READY');
    expect(templateForEvent('order_preparing')).toBeNull();
    expect(templateForEvent('payment_confirmed')).toBeNull();
    expect(templateForEvent('request_opened')).toBe('REQUEST_RECEIPT');
  });

  it('el email informa el pedido, lleva el enlace, escapa el HTML y aclara que no es publicidad', () => {
    const mail = renderMail('ORDER_CANCELLED', {
      storeName: 'Café <b>Esquina</b>',
      storePhone: null,
      number: 12,
      total: '640.00',
      currency: 'UYU',
      fulfillment: 'PICKUP',
      trackingUrl: 'https://cafe.flikker.uy/pedido/abc',
      paymentStatus: 'REFUND_PENDING',
    });
    expect(mail.subject).toBe('Tu pedido #12 fue cancelado');
    expect(mail.text).toContain('tiene que devolverte el dinero');
    expect(mail.text).not.toMatch(/devolvimos|reembolsado/i);
    expect(mail.text).toContain('https://cafe.flikker.uy/pedido/abc');
    expect(mail.html).not.toContain('<b>Esquina</b>');
    expect(mail.text).toContain('No es publicidad');
  });

  it('la bandeja simulada nunca guarda el enlace y es idempotente por clave', async () => {
    const m = new SimulatedMailer();
    const msg = {
      to: 'a@b.com',
      subject: 's',
      text: 'Seguí: https://x.flikker.uy/pedido/SECRETO123',
      html: '',
      idempotencyKey: 'n-1',
    };
    await m.send(msg);
    await m.send(msg);
    expect(m.inbox).toHaveLength(1);
    expect(m.inbox[0].text).not.toContain('SECRETO123');
  });
});
