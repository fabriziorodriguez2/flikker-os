import {
  circlePolygon,
  distanceMeters,
  isSelfIntersecting,
  pointInRing,
  type Position,
  resolveZone,
  ringAreaM2,
  ringsOverlap,
  validatePolygon,
} from './geometry';

// Pocitos, Montevideo.
const STORE = { lat: -34.9105, lng: -56.1505 };

/** Cuadrado de ~`size` metros con esquina inferior izquierda en (lat,lng). */
function square(lat: number, lng: number, sizeDeg = 0.01): Position[] {
  return [
    [lng, lat],
    [lng + sizeDeg, lat],
    [lng + sizeDeg, lat + sizeDeg],
    [lng, lat + sizeDeg],
    [lng, lat],
  ];
}

describe('geometría de zonas', () => {
  it('distancia haversine razonable (1 km aprox. por 0,009° de latitud)', () => {
    const d = distanceMeters(STORE, { lat: STORE.lat + 0.009, lng: STORE.lng });
    expect(d).toBeGreaterThan(990);
    expect(d).toBeLessThan(1010);
  });

  it('un radio genera un anillo cerrado cuyos puntos están a esa distancia', () => {
    const polygon = circlePolygon(STORE, 1500);
    const ring = polygon.coordinates[0];
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    for (const [lng, lat] of ring) {
      expect(Math.abs(distanceMeters(STORE, { lat, lng }) - 1500)).toBeLessThan(
        2,
      );
    }
    // Determinístico: mismo input, mismo polígono.
    expect(circlePolygon(STORE, 1500)).toEqual(polygon);
  });

  it('adentro / afuera / en el borde', () => {
    const ring = square(-34.92, -56.16);
    expect(pointInRing({ lat: -34.915, lng: -56.155 }, ring)).toBe(true);
    expect(pointInRing({ lat: -34.9, lng: -56.155 }, ring)).toBe(false);
    expect(pointInRing({ lat: -34.92, lng: -56.155 }, ring)).toBe(true);
    const circle = circlePolygon(STORE, 1000).coordinates[0];
    expect(pointInRing(STORE, circle)).toBe(true);
    expect(pointInRing({ lat: STORE.lat + 0.02, lng: STORE.lng }, circle)).toBe(
      false,
    );
  });

  it('área de un cuadrado de ~1 km de lado', () => {
    const area = ringAreaM2(square(-34.92, -56.16, 0.009));
    expect(area).toBeGreaterThan(0.75e6);
    expect(area).toBeLessThan(0.95e6);
  });

  it('detecta un polígono que se cruza (moño)', () => {
    const bowtie: Position[] = [
      [-56.16, -34.92],
      [-56.15, -34.91],
      [-56.15, -34.92],
      [-56.16, -34.91],
      [-56.16, -34.92],
    ];
    expect(isSelfIntersecting(bowtie)).toBe(true);
    expect(isSelfIntersecting(square(-34.92, -56.16))).toBe(false);
  });

  it('superposición: se tocan, contienen o están separadas', () => {
    const a = square(-34.92, -56.16);
    expect(ringsOverlap(a, square(-34.915, -56.155))).toBe(true);
    expect(ringsOverlap(a, square(-34.918, -56.158, 0.002))).toBe(true); // contenida
    expect(ringsOverlap(a, square(-34.85, -56.1))).toBe(false);
  });

  describe('validatePolygon', () => {
    const poly = (ring: unknown) => ({ type: 'Polygon', coordinates: [ring] });

    it('acepta y cierra un anillo abierto', () => {
      const open = square(-34.92, -56.16).slice(0, 4);
      const result = validatePolygon(poly(open), STORE);
      expect(result.ok).toBe(true);
      if (result.ok) {
        const ring = result.polygon.coordinates[0];
        expect(ring).toHaveLength(5);
        expect(ring[0]).toEqual(ring[4]);
      }
    });

    it.each([
      [
        'no es polígono',
        { type: 'Point', coordinates: [0, 0] },
        'NOT_A_POLYGON',
      ],
      [
        'con huecos',
        { type: 'Polygon', coordinates: [[], []] },
        'NOT_A_POLYGON',
      ],
      [
        'dos puntos',
        poly([
          [-56.16, -34.92],
          [-56.15, -34.92],
        ]),
        'TOO_FEW_VERTICES',
      ],
      [
        'coordenadas fuera de rango',
        poly([
          [-56.16, -134.92],
          [-56.15, -34.92],
          [-56.15, -34.91],
        ]),
        'INVALID_COORDINATES',
      ],
      [
        'texto en vez de número',
        poly([
          ['a', 'b'],
          [-56.15, -34.92],
          [-56.15, -34.91],
        ]),
        'INVALID_COORDINATES',
      ],
      ['diminuto', poly(square(-34.92, -56.16, 0.0001)), 'TOO_SMALL'],
      ['en otro país', poly(square(-12.0, -77.0)), 'TOO_FAR_FROM_STORE'],
    ])('rechaza: %s', (_label, input, problem) => {
      expect(validatePolygon(input, STORE)).toEqual({ ok: false, problem });
    });

    it('rechaza más de 100 vértices', () => {
      const ring = circlePolygon(STORE, 2000, 120).coordinates[0];
      expect(validatePolygon(poly(ring), STORE)).toEqual({
        ok: false,
        problem: 'TOO_MANY_VERTICES',
      });
    });
  });

  describe('regla determinística de superposición', () => {
    const base = new Date('2026-11-01T00:00:00Z');
    const zone = (
      id: string,
      priority: number,
      ring: Position[],
      minutes = 0,
      active = true,
    ) => ({
      id,
      priority,
      active,
      ring,
      createdAt: new Date(base.getTime() + minutes * 60_000),
    });
    const point = { lat: -34.915, lng: -56.155 };
    const big = square(-34.93, -56.17, 0.03);
    const small = square(-34.92, -56.16);

    it('gana la de menor prioridad, sin importar el orden de entrada', () => {
      const a = zone('a', 1, big);
      const b = zone('b', 0, small);
      expect(resolveZone(point, [a, b])?.id).toBe('b');
      expect(resolveZone(point, [b, a])?.id).toBe('b');
    });

    it('empate de prioridad: la más vieja; después el id', () => {
      expect(
        resolveZone(point, [zone('z', 0, big, 5), zone('y', 0, small, 1)])?.id,
      ).toBe('y');
      expect(
        resolveZone(point, [zone('b', 0, big), zone('a', 0, small)])?.id,
      ).toBe('a');
    });

    it('las inactivas no cuentan; fuera de todas → null', () => {
      expect(
        resolveZone(point, [zone('b', 0, small, 0, false), zone('a', 1, big)])
          ?.id,
      ).toBe('a');
      expect(
        resolveZone({ lat: -34.5, lng: -56.0 }, [zone('a', 0, big)]),
      ).toBeNull();
    });
  });
});
