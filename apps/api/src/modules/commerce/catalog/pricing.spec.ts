import { CommerceProductStatus } from '@prisma/client';
import {
  groupConfigProblem,
  groupIssue,
  isAvailableNow,
  nameKey,
  quoteSelection,
  ruleLabel,
  type PricingGroup,
  type PricingProduct,
  type PricingVariant,
} from './pricing';

const now = new Date('2026-11-15T15:00:00Z');
const later = new Date('2026-11-16T03:00:00Z');

const product = (patch: Partial<PricingProduct> = {}): PricingProduct => ({
  id: 'p1',
  name: 'Café',
  status: CommerceProductStatus.ACTIVE,
  archivedAt: null,
  hasVariants: false,
  price: '120.00',
  currency: 'UYU',
  soldOutUntil: null,
  trackStock: false,
  stockQuantity: null,
  ...patch,
});

const variants: PricingVariant[] = [
  {
    id: 'v-s',
    name: 'Chico',
    price: '100.00',
    soldOutUntil: null,
    position: 0,
  },
  {
    id: 'v-m',
    name: 'Mediano',
    price: '130.50',
    soldOutUntil: null,
    position: 1,
  },
  {
    id: 'v-l',
    name: 'Grande',
    price: '160.00',
    soldOutUntil: null,
    trackStock: true,
    stockQuantity: 0,
    position: 2,
  },
];

const milk: PricingGroup = {
  id: 'g-milk',
  name: 'Tipo de leche',
  multiple: false,
  minSelect: 1,
  maxSelect: 1,
  archivedAt: null,
  options: [
    { id: 'o-entera', name: 'Entera', priceDelta: '0.00', soldOutUntil: null },
    {
      id: 'o-almendra',
      name: 'Almendra',
      priceDelta: '40.00',
      soldOutUntil: null,
    },
    { id: 'o-avena', name: 'Avena', priceDelta: '35.00', soldOutUntil: later },
  ],
};

const extras: PricingGroup = {
  id: 'g-extras',
  name: 'Adicionales',
  multiple: true,
  minSelect: 0,
  maxSelect: 3,
  archivedAt: null,
  options: [
    {
      id: 'o-shot',
      name: 'Shot extra',
      priceDelta: '30.10',
      soldOutUntil: null,
    },
    { id: 'o-crema', name: 'Crema', priceDelta: '20.20', soldOutUntil: null },
    { id: 'o-canela', name: 'Canela', priceDelta: '0.00', soldOutUntil: null },
    {
      id: 'o-caramelo',
      name: 'Caramelo',
      priceDelta: '25.00',
      soldOutUntil: null,
      enabled: false,
    },
    {
      id: 'o-vieja',
      name: 'Vieja',
      priceDelta: '99.00',
      soldOutUntil: null,
      archivedAt: now,
    },
  ],
};

describe('C2.3 — precio de una selección', () => {
  it('producto simple: precio base + adicionales, exacto (sin floats)', () => {
    const q = quoteSelection(
      product(),
      [],
      [milk, extras],
      { optionIds: ['o-entera', 'o-shot', 'o-crema'] },
      now,
    );
    // 120 + 0 + 30.10 + 20.20 = 170.30 (en float daría 170.29999…)
    expect(q).toMatchObject({
      ok: true,
      basePrice: '120.00',
      optionsTotal: '50.30',
      unitPrice: '170.30',
      total: '170.30',
    });
    expect(q.errors).toEqual([]);
  });

  it('con variantes: precio de la variante (absoluto) + adicionales; cantidad multiplica', () => {
    const q = quoteSelection(
      product({ hasVariants: true }),
      variants,
      [milk],
      { variantId: 'v-m', optionIds: ['o-almendra'], quantity: 3 },
      now,
    );
    expect(q).toMatchObject({
      ok: true,
      basePrice: '130.50',
      unitPrice: '170.50',
      total: '511.50',
      quantity: 3,
    });
    expect(q.snapshot).toMatchObject({
      variant: { id: 'v-m', name: 'Mediano', price: '130.50' },
      options: [
        {
          groupId: 'g-milk',
          groupName: 'Tipo de leche',
          optionId: 'o-almendra',
          name: 'Almendra',
          priceDelta: '40.00',
        },
      ],
      unitPrice: '170.50',
      total: '511.50',
      currency: 'UYU',
    });
  });

  it('determinístico: el orden en que se eligen no cambia el resultado', () => {
    const a = quoteSelection(
      product(),
      [],
      [milk, extras],
      { optionIds: ['o-crema', 'o-entera', 'o-shot'] },
      now,
    );
    const b = quoteSelection(
      product(),
      [],
      [milk, extras],
      { optionIds: ['o-shot', 'o-crema', 'o-entera'] },
      now,
    );
    expect(a).toEqual(b);
    expect(a.snapshot.options.map((o) => o.optionId)).toEqual([
      'o-entera',
      'o-shot',
      'o-crema',
    ]);
  });

  it('falta la variante: incompleto, y muestra el precio más bajo mientras tanto', () => {
    const q = quoteSelection(
      product({ hasVariants: true }),
      variants,
      [],
      {},
      now,
    );
    expect(q.complete).toBe(false);
    expect(q.basePrice).toBe('100.00');
    expect(q.errors.map((e) => e.code)).toEqual(['VARIANT_REQUIRED']);
  });

  it('variante agotada (stock 0) o archivada; variante en producto simple', () => {
    const sold = quoteSelection(
      product({ hasVariants: true }),
      variants,
      [],
      { variantId: 'v-l' },
      now,
    );
    expect(sold).toMatchObject({
      complete: true,
      available: false,
      ok: false,
      unitPrice: '160.00',
    });
    expect(sold.errors[0].code).toBe('VARIANT_UNAVAILABLE');
    const archived = quoteSelection(
      product({ hasVariants: true }),
      variants.map((v) => (v.id === 'v-s' ? { ...v, archivedAt: now } : v)),
      [],
      { variantId: 'v-s' },
      now,
    );
    expect(archived.errors[0].code).toBe('VARIANT_NOT_FOUND');
    expect(
      quoteSelection(product(), variants, [], { variantId: 'v-s' }, now)
        .errors[0].code,
    ).toBe('VARIANT_NOT_EXPECTED');
  });

  it('mínimos y máximos: obligatorio sin elegir, y más de lo permitido', () => {
    const none = quoteSelection(product(), [], [milk, extras], {}, now);
    expect(none.complete).toBe(false);
    expect(none.errors).toEqual([
      expect.objectContaining({
        code: 'GROUP_MIN',
        groupId: 'g-milk',
        message: 'Elegí una opción en "Tipo de leche".',
      }),
    ]);
    const two = quoteSelection(
      product(),
      [],
      [milk],
      { optionIds: ['o-entera', 'o-almendra'] },
      now,
    );
    expect(two.errors.map((e) => e.code)).toEqual(['GROUP_MAX']);
    const four = quoteSelection(
      product(),
      [],
      [
        {
          ...extras,
          options: extras.options.map((o) => ({
            ...o,
            enabled: true,
            archivedAt: null,
          })),
        },
      ],
      { optionIds: ['o-shot', 'o-crema', 'o-canela', 'o-caramelo'] },
      now,
    );
    expect(four.errors.map((e) => e.code)).toEqual(['GROUP_MAX']);
  });

  it('opciones agotadas, desactivadas, archivadas, duplicadas o de otro grupo', () => {
    const q = quoteSelection(
      product(),
      [],
      [milk, extras],
      {
        optionIds: [
          'o-avena',
          'o-caramelo',
          'o-vieja',
          'o-shot',
          'o-shot',
          'otra',
        ],
      },
      now,
    );
    const codes = q.errors.map((e) => e.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'OPTION_UNAVAILABLE',
        'OPTION_NOT_FOUND',
        'OPTION_DUPLICATED',
      ]),
    );
    expect(codes.filter((c) => c === 'OPTION_UNAVAILABLE')).toHaveLength(2); // avena (hoy) y caramelo (desactivada)
    // El duplicado no se suma dos veces.
    expect(q.optionsTotal).toBe('90.10'); // avena 35 + caramelo 25 + shot 30.10
    expect(q.ok).toBe(false);
  });

  it('grupo imposible: obligatorio sin opciones disponibles → no se puede pedir', () => {
    const allOut: PricingGroup = {
      ...milk,
      options: milk.options.map((o) => ({ ...o, soldOutUntil: later })),
    };
    expect(groupIssue(allOut, now)).toMatch(/no tiene opciones disponibles/);
    const q = quoteSelection(
      product(),
      [],
      [allOut],
      { optionIds: ['o-entera'] },
      now,
    );
    expect(q.available).toBe(false);
    expect(q.errors.map((e) => e.code)).toContain('GROUP_IMPOSSIBLE');
    // Opcional sin opciones disponibles: no bloquea.
    expect(groupIssue({ ...allOut, minSelect: 0 }, now)).toBeNull();
  });

  it('grupos archivados no cuentan', () => {
    const q = quoteSelection(
      product(),
      [],
      [{ ...milk, archivedAt: now }],
      {},
      now,
    );
    expect(q.ok).toBe(true);
  });

  it('producto no vendible: borrador, agotado hoy o sin stock (si es simple)', () => {
    expect(
      quoteSelection(
        product({ status: CommerceProductStatus.DRAFT }),
        [],
        [],
        {},
        now,
      ).available,
    ).toBe(false);
    expect(
      quoteSelection(product({ soldOutUntil: later }), [], [], {}, now)
        .available,
    ).toBe(false);
    expect(
      quoteSelection(
        product({ trackStock: true, stockQuantity: 0 }),
        [],
        [],
        {},
        now,
      ).available,
    ).toBe(false);
    // Con variantes, el stock del producto principal no cuenta.
    expect(
      quoteSelection(
        product({ hasVariants: true, trackStock: true, stockQuantity: 0 }),
        variants,
        [],
        { variantId: 'v-s' },
        now,
      ).ok,
    ).toBe(true);
  });

  it('cantidad inválida', () => {
    expect(
      quoteSelection(product(), [], [], { quantity: 0 }, now).errors[0].code,
    ).toBe('INVALID_QUANTITY');
    expect(
      quoteSelection(product(), [], [], { quantity: 1.5 }, now).complete,
    ).toBe(false);
  });

  it('configuración de grupos: imposibles se rechazan al guardar', () => {
    const base = { multiple: true, minSelect: 0, maxSelect: 3, optionCount: 3 };
    expect(groupConfigProblem(base)).toBeNull();
    expect(groupConfigProblem({ ...base, minSelect: 4, maxSelect: 3 })).toMatch(
      /mínimo/,
    );
    expect(groupConfigProblem({ ...base, maxSelect: 5 })).toMatch(/superar/);
    expect(
      groupConfigProblem({ ...base, multiple: false, maxSelect: 2 }),
    ).toMatch(/única/);
    expect(groupConfigProblem({ ...base, optionCount: 0 })).toMatch(
      /al menos una/,
    );
    expect(groupConfigProblem({ ...base, maxSelect: 0 })).toMatch(/al menos 1/);
    expect(groupConfigProblem({ ...base, minSelect: -1 })).toMatch(/enteros/);
  });

  it('textos de reglas y nombres normalizados', () => {
    expect(ruleLabel({ minSelect: 1, maxSelect: 1 })).toBe('Elegí 1');
    expect(ruleLabel({ minSelect: 0, maxSelect: 3 })).toBe('Opcional, hasta 3');
    expect(ruleLabel({ minSelect: 1, maxSelect: 3 })).toBe('Elegí entre 1 y 3');
    expect(nameKey('  Grándé   Extra ')).toBe('grande extra');
    expect(isAvailableNow({ soldOutUntil: null, enabled: true }, now)).toBe(
      true,
    );
  });
});
