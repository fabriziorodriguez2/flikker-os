import { Prisma } from '@prisma/client';
import {
  brandImage,
  clip,
  decodeImageDataUri,
  openNow,
  publicQuote,
  safeColor,
  storeView,
  type BusinessRow,
  type StoreRow,
} from './storefront-views';
import type { QuoteResult } from '../catalog/pricing';

const tz = 'America/Montevideo'; // UTC-3, sin horario de verano
// Lunes 2026-11-16, 14:00 en Montevideo = 17:00 UTC.
const mondayAt = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(2026, 10, 16, h + 3, m));
};

describe('storefront-views (C2.4)', () => {
  it('safeColor solo deja pasar #rrggbb (nada inyectable en CSS)', () => {
    expect(safeColor('#1F6F5C')).toBe('#1f6f5c');
    expect(safeColor(' #abcdef ')).toBe('#abcdef');
    for (const bad of [
      'red',
      '#fff',
      '#12345g',
      'url(x)',
      '#000000;}body{',
      null,
      undefined,
      '',
    ]) {
      expect(safeColor(bad as string)).toBeNull();
    }
  });

  it('brandImage: https pasa; data URI va inline solo en la vista previa; el resto se descarta', () => {
    expect(brandImage('https://cdn.test/logo.png', 'public')).toEqual({
      url: 'https://cdn.test/logo.png',
    });
    const data = 'data:image/png;base64,AAAA';
    expect(brandImage(data, 'preview')).toEqual({ url: data });
    expect(brandImage(data, 'public')).toEqual({
      version: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
    expect(brandImage('http://inseguro.test/x.png', 'public')).toBeNull();
    expect(brandImage('javascript:alert(1)', 'public')).toBeNull();
    expect(brandImage('', 'public')).toBeNull();
  });

  it('decodeImageDataUri rechaza SVG y cualquier cosa que no sea imagen base64', () => {
    expect(
      decodeImageDataUri('data:image/png;base64,iVBORw0KGgo=')?.contentType,
    ).toBe('image/png');
    expect(decodeImageDataUri('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
    expect(decodeImageDataUri('data:text/html;base64,PGgxPg==')).toBeNull();
    expect(decodeImageDataUri('https://x.test/a.png')).toBeNull();
  });

  it('openNow respeta intervalos, días cerrados y cierres después de medianoche', () => {
    const hours = {
      mon: [
        { open: '08:00', close: '12:00' },
        { open: '20:00', close: '02:00' },
      ],
      sun: [{ open: '22:00', close: '03:00' }],
    };
    expect(openNow(hours, [], tz, mondayAt('09:30'))).toBe(true);
    expect(openNow(hours, [], tz, mondayAt('14:00'))).toBe(false);
    expect(openNow(hours, [], tz, mondayAt('23:00'))).toBe(true);
    // 01:00 del lunes: sigue abierto el turno del domingo.
    expect(openNow(hours, [], tz, mondayAt('01:00'))).toBe(true);
    expect(openNow(hours, [], tz, mondayAt('03:30'))).toBe(false);
    // Lunes marcado como cerrado.
    expect(openNow(hours, ['2026-11-16'], tz, mondayAt('09:30'))).toBe(false);
    // Sin horario: no se inventa "abierto".
    expect(openNow(null, [], tz, mondayAt('09:30'))).toBeNull();
  });

  it('storeView arma solo campos públicos, con fallbacks del negocio', () => {
    const store: StoreRow = {
      subdomain: 'cafelaesquina',
      publicName: null,
      description: '  ',
      logoUrl: null,
      coverImageUrl: null,
      primaryColor: 'nope',
      secondaryColor: null,
      phone: '099 123 456',
      email: null,
      addressLine: 'Rivera 1234',
      city: 'Montevideo',
      region: null,
      latitude: -34.9,
      longitude: -56.16,
      locationConfirmedAt: null,
      currency: null,
      timezone: null,
      pickupEnabled: true,
      deliveryEnabled: false,
      orderHours: { mon: [{ open: '08:00', close: '20:00' }] },
      pickupHours: 'basura',
      deliveryHours: null,
      closedDates: ['2026-11-01', '2026-11-20', '2027-06-01'],
      prepTimeMinutes: 15,
      minOrderAmount: new Prisma.Decimal('300'),
      buyerInstructions: null,
      cancellationPolicy: 'Hasta 10 minutos.',
    };
    const business: BusinessRow = {
      name: 'Café La Esquina',
      shortBio: 'Café de barrio',
      description: null,
      logoUrl: 'https://cdn.test/logo.png',
      primaryColor: '#AA5500',
      secondaryColor: null,
      currency: 'UYU',
      timezone: null,
    };
    const zones = [
      {
        name: 'Pocitos',
        fee: new Prisma.Decimal('90'),
        etaMinMinutes: 30,
        etaMaxMinutes: 45,
      },
    ];
    const v = storeView(store, business, zones, 'public', mondayAt('10:00'));
    expect(v.name).toBe('Café La Esquina');
    expect(v.description).toBe('Café de barrio');
    expect(v.logo).toEqual({ url: 'https://cdn.test/logo.png' });
    // El color inválido de la tienda NO cae al del negocio: la tienda manda.
    expect(v.colors.primary).toBeNull();
    expect(v.currency).toBe('UYU');
    expect(v.timezone).toBe('America/Montevideo');
    // Sin pin confirmado no se publican coordenadas.
    expect(v.location.coordinates).toBeNull();
    // Delivery apagado: sin zonas.
    expect(v.fulfillment.zones).toEqual([]);
    expect(v.fulfillment.minOrderAmount).toBe('300.00');
    expect(v.hours.pickup).toBeNull();
    // Solo los próximos 30 días.
    expect(v.hours.closedDates).toEqual(['2026-11-20']);
    expect(v.hours.openNow).toBe(true);
    expect(Object.keys(v)).not.toContain('businessId');
  });

  it('publicQuote traduce mensajes para quien compra y no expone el snapshot', () => {
    const q = {
      ok: false,
      complete: false,
      available: false,
      currency: 'UYU',
      basePrice: '100.00',
      optionsTotal: '0.00',
      unitPrice: '100.00',
      quantity: 1,
      total: '100.00',
      errors: [
        {
          code: 'VARIANT_REQUIRED',
          message: 'Elegí una opción de la variante.',
        },
        {
          code: 'GROUP_IMPOSSIBLE',
          message: '"Leche" es obligatorio y no tiene opciones…',
          groupId: 'g1',
        },
      ],
      snapshot: { variant: { sku: 'SECRETO' } },
    } as unknown as QuoteResult;
    const out = publicQuote(q, 'Tamaño');
    expect(out.errors).toEqual([
      { code: 'VARIANT_REQUIRED', message: 'Elegí tamaño.' },
      {
        code: 'GROUP_IMPOSSIBLE',
        message: 'Este producto no se puede pedir en este momento.',
        groupId: 'g1',
      },
    ]);
    expect(JSON.stringify(out)).not.toContain('SECRETO');
  });

  it('clip recorta descripciones largas sin cortar en blanco', () => {
    expect(clip('hola', 10)).toBe('hola');
    expect(clip('una descripción bastante larga', 10)).toBe('una descr…');
    expect(clip(null, 10)).toBeNull();
  });
});
