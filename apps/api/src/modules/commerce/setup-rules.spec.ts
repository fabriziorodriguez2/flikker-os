import {
  normalizeSubdomain,
  subdomainProblem,
  suggestSubdomain,
} from './subdomain';
import {
  stepProblems,
  type StoreForSteps,
  validateClosedDates,
  validateImage,
  validateWeeklyHours,
} from './setup-rules';

describe('subdominio', () => {
  it.each([
    ['barfraternidad', null],
    ['bar-fraternidad', null],
    ['cafe24', null],
    ['ab', 'LENGTH'],
    ['a'.repeat(31), 'LENGTH'],
    ['-bar', 'FORMAT'],
    ['bar-', 'FORMAT'],
    ['bar--x', 'FORMAT'],
    ['café', 'FORMAT'],
    ['bar fraternidad', 'FORMAT'],
    ['bar_x', 'FORMAT'],
    ['www', 'RESERVED'],
    ['flikker', 'RESERVED'],
    ['admin', 'RESERVED'],
  ])('%s → %s', (name, problem) => {
    expect(subdomainProblem(name)).toBe(problem);
  });

  it('normaliza mayúsculas y espacios, sin inventar', () => {
    expect(normalizeSubdomain('  BarFraternidad ')).toBe('barfraternidad');
  });

  it('sugiere a partir del nombre, sin tildes ni espacios', () => {
    expect(suggestSubdomain('Bar Fraternidad')).toBe('barfraternidad');
    expect(suggestSubdomain('Panadería Ñandú')).toBe('panaderianandu');
    expect(suggestSubdomain('A')).toBe('');
  });
});

describe('horarios', () => {
  it('acepta franjas normales, varias por día y cruce de medianoche al final', () => {
    const result = validateWeeklyHours({
      mon: [
        { open: '19:00', close: '02:00' },
        { open: '09:00', close: '13:00' },
      ],
      sat: [{ open: '10:00', close: '24:00' }],
      sun: [],
    });
    expect(result).toEqual({
      ok: true,
      value: {
        mon: [
          { open: '09:00', close: '13:00' },
          { open: '19:00', close: '02:00' },
        ],
        sat: [{ open: '10:00', close: '24:00' }],
      },
    });
  });

  it.each([
    [{ mon: [{ open: '9:00', close: '13:00' }] }, 'HH:MM'],
    [{ funday: [] }, 'Día desconocido'],
    [{ mon: [{ open: '10:00', close: '10:00' }] }, 'misma hora'],
    [
      {
        mon: [
          { open: '09:00', close: '14:00' },
          { open: '13:00', close: '18:00' },
        ],
      },
      'superponen',
    ],
    [
      {
        mon: [
          { open: '22:00', close: '02:00' },
          { open: '23:00', close: '23:30' },
        ],
      },
      'superponen',
    ],
    [
      {
        mon: [
          { open: '20:00', close: '01:00' },
          { open: '21:00', close: '23:00' },
        ],
      },
      'superponen',
    ],
  ])('rechaza %j', (input, message) => {
    const result = validateWeeklyHours(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain(message);
  });

  it('fechas cerradas: válidas, únicas y ordenadas; rechaza fechas que no existen', () => {
    expect(
      validateClosedDates(['2026-12-25', '2026-01-01', '2026-12-25']),
    ).toEqual({
      ok: true,
      value: ['2026-01-01', '2026-12-25'],
    });
    expect(validateClosedDates(['2026-02-30']).ok).toBe(false);
    expect(validateClosedDates(['25/12/2026']).ok).toBe(false);
  });
});

describe('imágenes', () => {
  const png = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0,
  ]).toString('base64');
  it('acepta PNG real y https', () => {
    expect(validateImage(`data:image/png;base64,${png}`, 1000)).toEqual({
      ok: true,
    });
    expect(validateImage('https://cdn.example.com/logo.png', 1000)).toEqual({
      ok: true,
    });
  });
  it('rechaza SVG, http, encabezado mentiroso y archivos pesados', () => {
    expect(validateImage('data:image/svg+xml;base64,PHN2Zz4=', 1000).ok).toBe(
      false,
    );
    expect(validateImage('http://example.com/a.png', 1000).ok).toBe(false);
    expect(validateImage(`data:image/jpeg;base64,${png}`, 1000).ok).toBe(false);
    expect(validateImage(`data:image/png;base64,${png}`, 4).ok).toBe(false);
  });
});

describe('qué falta en cada paso', () => {
  const complete: StoreForSteps = {
    publicName: 'Bar Fraternidad',
    phone: '+598 99 123 456',
    email: 'pedidos@bar.uy',
    addressLine: 'Av. Brasil 2800',
    city: 'Montevideo',
    region: 'Montevideo',
    country: 'UY',
    latitude: -34.9,
    longitude: -56.15,
    currency: 'UYU',
    timezone: 'America/Montevideo',
    subdomain: 'barfraternidad',
    pickupEnabled: true,
    deliveryEnabled: true,
    orderHours: { mon: [{ open: '09:00', close: '18:00' }] },
    prepTimeMinutes: 20,
    paymentIntent: { mercadoPago: true },
  };

  it('una tienda completa no tiene pendientes', () => {
    expect(stepProblems(6, complete, 1)).toEqual([]);
  });

  it('sin modalidad no se puede continuar', () => {
    expect(
      stepProblems(
        2,
        { ...complete, pickupEnabled: false, deliveryEnabled: false },
        0,
      ),
    ).toEqual(['Elegí al menos una forma de entrega.']);
  });

  it('solo retiro: no exige zonas', () => {
    expect(stepProblems(3, { ...complete, deliveryEnabled: false }, 0)).toEqual(
      [],
    );
    expect(stepProblems(3, complete, 0)).toEqual([
      'Creá al menos una zona de reparto activa.',
    ]);
  });

  it('sin ubicación ni subdominio, el paso 1 lo dice', () => {
    const problems = stepProblems(
      1,
      { ...complete, latitude: null, subdomain: null },
      1,
    );
    expect(problems).toEqual([
      'Ubicá tu local en el mapa.',
      'Elegí la dirección de tu tienda.',
    ]);
  });

  it('sin método de pago elegido no se puede cerrar el paso 5', () => {
    expect(stepProblems(5, { ...complete, paymentIntent: null }, 1)).toEqual([
      'Elegí cómo te gustaría cobrar.',
    ]);
  });
});
