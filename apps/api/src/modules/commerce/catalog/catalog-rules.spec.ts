import { CommerceProductStatus } from '@prisma/client';
import {
  availabilityOf,
  catalogLimitsFromEnv,
  endOfLocalDay,
  parseMoney,
  slugify,
  uniqueSlug,
} from './catalog-rules';

describe('C2.2 — reglas del catálogo', () => {
  describe('precios exactos', () => {
    it.each([
      ['250', '250.00'],
      ['250.5', '250.50'],
      ['250,50', '250.50'],
      [' 1200 ', '1200.00'],
      [0, '0.00'],
      [99.99, '99.99'],
      ['10000000', '10000000.00'],
      // 0.1 + 0.2 en float no es 0.3; acá nunca se suma con floats.
      ['0.30', '0.30'],
    ])('%j → %s', (input, expected) => {
      expect(parseMoney(input)).toBe(expected);
    });

    it.each([
      ['-1'],
      [-5],
      ['1.234'],
      ['1e3'],
      ['abc'],
      [''],
      ['10000000.01'],
      [NaN],
      [Infinity],
      [null],
      [{}],
      ['12.'],
      ['.5'],
    ])('rechaza %j', (input) => {
      expect(parseMoney(input)).toBeNull();
    });
  });

  it('slugs legibles y únicos por tienda', () => {
    expect(slugify('Hamburguesa Clásica Ñandú')).toBe(
      'hamburguesa-clasica-nandu',
    );
    expect(slugify('  ¡¡¡  ')).toBe('producto');
    expect(uniqueSlug('cafe', new Set(['cafe', 'cafe-2']))).toBe('cafe-3');
    expect(uniqueSlug('te', new Set())).toBe('te');
  });

  describe('estado efectivo', () => {
    const base = {
      status: CommerceProductStatus.ACTIVE,
      soldOutUntil: null,
      trackStock: false,
      stockQuantity: null,
    };
    const now = new Date('2026-11-13T15:00:00Z');
    it.each([
      [{}, 'AVAILABLE'],
      [{ status: CommerceProductStatus.DRAFT }, 'DRAFT'],
      [{ status: CommerceProductStatus.INACTIVE }, 'INACTIVE'],
      [{ status: CommerceProductStatus.ARCHIVED }, 'ARCHIVED'],
      [{ soldOutUntil: new Date('2026-11-14T03:00:00Z') }, 'SOLD_OUT'],
      [{ soldOutUntil: new Date('2026-11-13T03:00:00Z') }, 'AVAILABLE'], // ya venció
      [{ trackStock: true, stockQuantity: 0 }, 'SOLD_OUT'],
      [{ trackStock: true, stockQuantity: 3 }, 'AVAILABLE'],
      [{ trackStock: false, stockQuantity: 0 }, 'AVAILABLE'], // sin control, se ignora
      [
        {
          status: CommerceProductStatus.DRAFT,
          trackStock: true,
          stockQuantity: 0,
        },
        'DRAFT',
      ],
    ])('%j → %s', (patch, expected) => {
      expect(availabilityOf({ ...base, ...patch }, now)).toBe(expected);
    });
  });

  it('con variantes: manda la disponibilidad de las variantes, no el stock propio', () => {
    const now = new Date('2026-11-13T15:00:00Z');
    const p = {
      status: CommerceProductStatus.ACTIVE,
      soldOutUntil: null,
      trackStock: true,
      stockQuantity: 0,
      hasVariants: true,
    };
    expect(availabilityOf(p, now, { anyVariantAvailable: true })).toBe(
      'AVAILABLE',
    );
    expect(availabilityOf(p, now, { anyVariantAvailable: false })).toBe(
      'SOLD_OUT',
    );
    expect(
      availabilityOf({ ...p, hasVariants: false, stockQuantity: 5 }, now, {
        blockedByGroup: true,
      }),
    ).toBe('SOLD_OUT');
  });

  it('"Agotado hoy" vence a la medianoche de la tienda', () => {
    // 13/11 15:00 UTC = 12:00 en Montevideo (UTC-3) → vence 14/11 00:00 local = 03:00 UTC.
    expect(
      endOfLocalDay(
        new Date('2026-11-13T15:00:00Z'),
        'America/Montevideo',
      ).toISOString(),
    ).toBe('2026-11-14T03:00:00.000Z');
    // 23:30 local del 13 (02:30 UTC del 14) → sigue siendo "hoy" local: vence 14/11 03:00 UTC.
    expect(
      endOfLocalDay(
        new Date('2026-11-14T02:30:00Z'),
        'America/Montevideo',
      ).toISOString(),
    ).toBe('2026-11-14T03:00:00.000Z');
    expect(
      endOfLocalDay(new Date('2026-11-13T15:00:00Z'), 'UTC').toISOString(),
    ).toBe('2026-11-14T00:00:00.000Z');
  });

  it('límites configurables; nunca más de 8 fotos por producto', () => {
    expect(catalogLimitsFromEnv({})).toEqual({
      maxProductsPerStore: 1000,
      maxCategoriesPerStore: 100,
      maxPhotosPerProduct: 8,
      maxVariantsPerProduct: 20,
      maxGroupsPerProduct: 10,
      maxOptionsPerGroup: 30,
      maxGroupsPerStore: 200,
    });
    expect(
      catalogLimitsFromEnv({
        COMMERCE_MAX_PHOTOS_PER_PRODUCT: '20',
      } as NodeJS.ProcessEnv).maxPhotosPerProduct,
    ).toBe(8);
    expect(
      catalogLimitsFromEnv({
        COMMERCE_MAX_PRODUCTS_PER_STORE: '50',
      } as NodeJS.ProcessEnv).maxProductsPerStore,
    ).toBe(50);
  });
});
