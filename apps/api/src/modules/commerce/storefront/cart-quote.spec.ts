import { CommerceProductStatus } from '@prisma/client';
import type { PricingGroup, PricingVariant } from '../catalog/pricing';
import { cartLineKey, quoteCart, type CartProduct } from './cart-quote';

const NOW = new Date('2026-11-16T15:00:00Z');
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function product(over: Partial<CartProduct> = {}): CartProduct {
  return {
    id: id(1),
    slug: 'latte',
    name: 'Latte',
    status: CommerceProductStatus.ACTIVE,
    archivedAt: null,
    hasVariants: false,
    price: '150.00',
    currency: 'UYU',
    soldOutUntil: null,
    trackStock: false,
    stockQuantity: null,
    variants: [],
    groups: [],
    ...over,
  };
}

const variant = (
  n: number,
  name: string,
  price: string,
  over: Partial<PricingVariant> = {},
): PricingVariant => ({
  id: id(n),
  name,
  price,
  soldOutUntil: null,
  archivedAt: null,
  enabled: true,
  trackStock: false,
  stockQuantity: null,
  ...over,
});

/** Leche: obligatorio, uno. Extras: opcional, hasta 2. */
const MILK: PricingGroup = {
  id: id(50),
  name: 'Leche',
  multiple: false,
  minSelect: 1,
  maxSelect: 1,
  archivedAt: null,
  options: [
    {
      id: id(51),
      name: 'Entera',
      priceDelta: '0',
      soldOutUntil: null,
      archivedAt: null,
      enabled: true,
    },
    {
      id: id(52),
      name: 'Almendras',
      priceDelta: '35.50',
      soldOutUntil: null,
      archivedAt: null,
      enabled: true,
    },
  ],
};
const EXTRAS: PricingGroup = {
  id: id(60),
  name: 'Extras',
  multiple: true,
  minSelect: 0,
  maxSelect: 2,
  archivedAt: null,
  options: [
    {
      id: id(61),
      name: 'Shot extra',
      priceDelta: '40.10',
      soldOutUntil: null,
      archivedAt: null,
      enabled: true,
    },
    {
      id: id(62),
      name: 'Canela',
      priceDelta: '0.20',
      soldOutUntil: null,
      archivedAt: null,
      enabled: true,
    },
  ],
};

const latte = product({
  hasVariants: true,
  variants: [variant(10, 'Chico', '140.00'), variant(11, 'Grande', '180.00')],
  groups: [MILK, EXTRAS],
});
const medialuna = product({
  id: id(2),
  slug: 'medialuna',
  name: 'Medialuna',
  price: '45.10',
});
const catalog = (...ps: CartProduct[]) => new Map(ps.map((p) => [p.id, p]));

describe('C3.1 — cotización del carrito', () => {
  it('producto simple: total = precio × cantidad, en Decimal', () => {
    const q = quoteCart(
      [{ productId: medialuna.id, quantity: 3 }],
      catalog(medialuna),
      'UYU',
      NOW,
    );
    expect(q.lines[0]).toMatchObject({
      status: 'OK',
      unitPrice: '45.10',
      total: '135.30',
      name: 'Medialuna',
    });
    expect(q.subtotal).toBe('135.30');
    expect(q.itemCount).toBe(3);
    expect(q.valid).toBe(true);
  });

  it('variante + adicional obligatorio + opcionales: sin errores de redondeo', () => {
    const q = quoteCart(
      [
        {
          key: 'a',
          productId: latte.id,
          variantId: id(11),
          optionIds: [id(52), id(61), id(62)],
          quantity: 2,
        },
      ],
      catalog(latte),
      'UYU',
      NOW,
    );
    // 180 + 35.50 + 40.10 + 0.20 = 255.80; × 2 = 511.60
    expect(q.lines[0]).toMatchObject({
      key: 'a',
      status: 'OK',
      variantName: 'Grande',
      unitPrice: '255.80',
      total: '511.60',
    });
    expect(q.lines[0].options.map((o) => o.name)).toEqual([
      'Almendras',
      'Shot extra',
      'Canela',
    ]);
    expect(q.subtotal).toBe('511.60');
  });

  it('falta la variante o el obligatorio → INVALID y no suma', () => {
    const q = quoteCart(
      [
        { productId: latte.id, optionIds: [id(51)], quantity: 1 },
        { productId: latte.id, variantId: id(10), quantity: 1 },
        { productId: medialuna.id, quantity: 1 },
      ],
      catalog(latte, medialuna),
      'UYU',
      NOW,
    );
    expect(q.lines.map((l) => l.status)).toEqual(['INVALID', 'INVALID', 'OK']);
    expect(q.lines[1].errors.map((e) => e.code)).toContain('GROUP_MIN');
    expect(q.subtotal).toBe('45.10');
    expect(q.valid).toBe(false);
  });

  it('más adicionales que el máximo → INVALID', () => {
    const q = quoteCart(
      [
        {
          productId: latte.id,
          variantId: id(10),
          optionIds: [id(51), id(61), id(62), id(52)],
          quantity: 1,
        },
      ],
      catalog(latte),
      'UYU',
      NOW,
    );
    expect(q.lines[0].status).toBe('INVALID');
  });

  it('producto archivado, pausado o de otra tienda (no viene en el catálogo) → REMOVED', () => {
    const q = quoteCart(
      [{ productId: id(99), quantity: 1 }],
      catalog(latte),
      'UYU',
      NOW,
    );
    expect(q.lines[0]).toMatchObject({
      status: 'REMOVED',
      slug: null,
      unitPrice: null,
      total: null,
    });
    expect(q.subtotal).toBe('0.00');
    expect(q.valid).toBe(false);
  });

  it('agotado hoy, variante agotada u opción agotada → UNAVAILABLE', () => {
    const soldOut = product({
      id: id(3),
      soldOutUntil: new Date('2026-11-17T03:00:00Z'),
    });
    const noGrande = product({
      ...latte,
      variants: [
        variant(10, 'Chico', '140.00'),
        variant(11, 'Grande', '180.00', { enabled: false }),
      ],
    });
    const q = quoteCart(
      [
        { productId: soldOut.id, quantity: 1 },
        {
          productId: noGrande.id,
          variantId: id(11),
          optionIds: [id(51)],
          quantity: 1,
        },
      ],
      catalog(soldOut, noGrande),
      'UYU',
      NOW,
    );
    expect(q.lines.map((l) => l.status)).toEqual([
      'UNAVAILABLE',
      'UNAVAILABLE',
    ]);
  });

  it('stock compartido entre líneas del mismo producto o variante, sin revelar cuántas quedan', () => {
    const cups = product({
      id: id(4),
      slug: 'taza',
      name: 'Taza',
      price: '690.00',
      trackStock: true,
      stockQuantity: 3,
    });
    const okQ = quoteCart(
      [{ productId: cups.id, quantity: 3 }],
      catalog(cups),
      'UYU',
      NOW,
    );
    expect(okQ.lines[0].status).toBe('OK');

    const tooMany = quoteCart(
      [
        { key: 'x', productId: cups.id, quantity: 2 },
        { key: 'y', productId: cups.id, quantity: 2 },
      ],
      catalog(cups),
      'UYU',
      NOW,
    );
    expect(tooMany.lines.map((l) => l.status)).toEqual([
      'UNAVAILABLE',
      'UNAVAILABLE',
    ]);
    expect(JSON.stringify(tooMany)).not.toMatch(/\b3\b.*unidad|quedan 3/i);

    const tracked = product({
      ...latte,
      variants: [
        variant(10, 'Chico', '140.00', { trackStock: true, stockQuantity: 1 }),
        variant(11, 'Grande', '180.00'),
      ],
    });
    const mixed = quoteCart(
      [
        {
          productId: tracked.id,
          variantId: id(10),
          optionIds: [id(51)],
          quantity: 1,
        },
        {
          productId: tracked.id,
          variantId: id(10),
          optionIds: [id(52)],
          quantity: 1,
        },
        {
          productId: tracked.id,
          variantId: id(11),
          optionIds: [id(51)],
          quantity: 5,
        },
      ],
      catalog(tracked),
      'UYU',
      NOW,
    );
    expect(mixed.lines.map((l) => l.status)).toEqual([
      'UNAVAILABLE',
      'UNAVAILABLE',
      'OK',
    ]);
    expect(mixed.subtotal).toBe('900.00');
  });

  it('cambio de precio: la misma línea se recalcula con el precio vigente', () => {
    const before = quoteCart(
      [{ productId: medialuna.id, quantity: 2 }],
      catalog(medialuna),
      'UYU',
      NOW,
    );
    const after = quoteCart(
      [{ productId: medialuna.id, quantity: 2 }],
      catalog({ ...medialuna, price: '52.00' }),
      'UYU',
      NOW,
    );
    expect(before.subtotal).toBe('90.20');
    expect(after.subtotal).toBe('104.00');
  });

  it('líneas repetidas se cotizan cada una (el navegador las une por clave canónica)', () => {
    const q = quoteCart(
      [
        { productId: medialuna.id, quantity: 1 },
        { productId: medialuna.id, quantity: 2 },
      ],
      catalog(medialuna),
      'UYU',
      NOW,
    );
    expect(q.subtotal).toBe('135.30');
    expect(cartLineKey(latte.id, id(10), [id(61), id(51)])).toBe(
      cartLineKey(latte.id, id(10), [id(51), id(61)]),
    );
    expect(cartLineKey(latte.id, id(10), [id(51)])).not.toBe(
      cartLineKey(latte.id, id(11), [id(51)]),
    );
  });

  it('otra moneda → INVALID; carrito vacío no es válido', () => {
    const usd = product({ id: id(5), currency: 'USD' });
    expect(
      quoteCart([{ productId: usd.id, quantity: 1 }], catalog(usd), 'UYU', NOW)
        .lines[0].status,
    ).toBe('INVALID');
    const empty = quoteCart([], catalog(), 'UYU', NOW);
    expect(empty).toMatchObject({
      valid: false,
      subtotal: '0.00',
      itemCount: 0,
    });
  });

  it('nunca expone SKU ni datos internos', () => {
    const withSku = product({
      ...latte,
      variants: [variant(10, 'Chico', '140.00', { sku: 'SKU-SECRETO' })],
    });
    const q = quoteCart(
      [
        {
          productId: withSku.id,
          variantId: id(10),
          optionIds: [id(51)],
          quantity: 1,
        },
      ],
      catalog(withSku),
      'UYU',
      NOW,
    );
    expect(JSON.stringify(q)).not.toContain('SKU-SECRETO');
  });
});
