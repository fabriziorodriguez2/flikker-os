import {
  approximateIntersection,
  classifyCandidate,
  neighborhoodConsistent,
  parseIntersection,
} from './geocode-quality';

describe('C2.0 — calidad de resultados de geocodificación', () => {
  describe('clasificación', () => {
    it.each([
      // Valores observados en la prueba real de Montevideo (2026-11-12/13).
      [
        'esquina devuelta como ciudad (Rambla Gandhi y Ellauri)',
        { resultType: 'city', confidence: 0.5, hasHouseNumber: false },
        null,
      ],
      [
        'Av. Brasil 2800 interpolada',
        { resultType: 'building', confidence: 0.75, hasHouseNumber: true },
        'APPROXIMATE',
      ],
      [
        'Buenos Aires 678',
        { resultType: 'building', confidence: 1, hasHouseNumber: true },
        'EXACT',
      ],
      [
        'Shopping Tres Cruces (0,9)',
        { resultType: 'amenity', confidence: 0.9, hasHouseNumber: true },
        'APPROXIMATE',
      ],
      [
        'Palacio Legislativo',
        { resultType: 'amenity', confidence: 1, hasHouseNumber: false },
        'EXACT',
      ],
      // Tipos genéricos: nunca, aunque la confianza sea alta.
      [
        'ciudad',
        { resultType: 'city', confidence: 1, hasHouseNumber: false },
        null,
      ],
      [
        'departamento',
        { resultType: 'state', confidence: 1, hasHouseNumber: false },
        null,
      ],
      [
        'país',
        { resultType: 'country', confidence: 1, hasHouseNumber: false },
        null,
      ],
      [
        'barrio',
        { resultType: 'suburb', confidence: 1, hasHouseNumber: false },
        null,
      ],
      [
        'código postal',
        { resultType: 'postcode', confidence: 1, hasHouseNumber: false },
        null,
      ],
      // Calle sin número: aproximada.
      [
        'calle sin número',
        { resultType: 'street', confidence: 1, hasHouseNumber: false },
        'APPROXIMATE',
      ],
      [
        'calle con número',
        { resultType: 'street', confidence: 0.97, hasHouseNumber: true },
        'EXACT',
      ],
      // Confianza insuficiente: no se ofrece.
      [
        'confianza 0,4',
        { resultType: 'building', confidence: 0.4, hasHouseNumber: true },
        null,
      ],
      // Sin confianza informada (Google, Nominatim): aproximado, nunca exacto.
      [
        'sin confianza',
        { resultType: null, confidence: null, hasHouseNumber: true },
        'APPROXIMATE',
      ],
    ])('%s', (_label, input, expected) => {
      expect(classifyCandidate(input)).toBe(expected);
    });
  });

  describe('detección de esquinas', () => {
    it.each([
      [
        'Rambla Gandhi y Ellauri, Montevideo',
        'Rambla Gandhi',
        'Ellauri',
        'Montevideo',
      ],
      ['Ellauri & Rambla Gandhi', 'Ellauri', 'Rambla Gandhi', null],
      ['Ellauri&Gandhi', 'Ellauri', 'Gandhi', null],
      [
        'José Ellauri esq. Rambla Gandhi, Montevideo',
        'José Ellauri',
        'Rambla Gandhi',
        'Montevideo',
      ],
      [
        'José Ellauri esquina con Rambla Gandhi',
        'José Ellauri',
        'Rambla Gandhi',
        null,
      ],
      ['Ellauri and Gandhi', 'Ellauri', 'Gandhi', null],
      ['Ellauri / Gandhi', 'Ellauri', 'Gandhi', null],
      ['Ellauri e Irigoitia', 'Ellauri', 'Irigoitia', null],
      [
        'Bulevar Artigas y 21 de Setiembre',
        'Bulevar Artigas',
        '21 de Setiembre',
        null,
      ],
    ])('"%s"', (query, first, second, locality) => {
      expect(parseIntersection(query)).toEqual({ first, second, locality });
    });

    it.each([
      'Avenida Brasil 2800, Montevideo',
      'Brasil 2800 y algo',
      'Buenos Aires 678',
      'Pocitos',
      'Rambla Gandhi',
      'A y B',
    ])('"%s" no es una esquina', (query) => {
      expect(parseIntersection(query)).toBeNull();
    });
  });

  describe('esquina aproximada a partir de las dos calles', () => {
    it('si las calles se tocan (≤ 120 m), propone el punto medio', () => {
      const result = approximateIntersection(
        [{ lat: -34.9206, lng: -56.1599 }],
        [
          { lat: -34.9207, lng: -56.1598 },
          { lat: -34.91, lng: -56.15 },
        ],
      );
      expect(result?.gapMeters).toBeLessThan(20);
      expect(result?.point.lat).toBeCloseTo(-34.92065, 4);
    });

    it('puntos de la prueba real (≈ 600 m): no se inventa la esquina', () => {
      const gandhi = [
        { lat: -34.92178, lng: -56.15048 },
        { lat: -34.92125, lng: -56.14996 },
      ];
      const ellauri = [
        { lat: -34.90901, lng: -56.15039 },
        { lat: -34.92021, lng: -56.15671 },
        { lat: -34.91591, lng: -56.15424 },
      ];
      expect(approximateIntersection(gandhi, ellauri)).toBeNull();
    });

    it('sin puntos de alguna calle, nada', () => {
      expect(approximateIntersection([], [{ lat: 0, lng: 0 }])).toBeNull();
    });
  });

  describe('dirección vs. barrio oficial', () => {
    it.each([
      ['Pocitos', 'Pocitos', true],
      ['pocitos nuevo', 'Pocitos', true],
      ['Villa Dolores', 'Parque Batlle, Villa Dolores', true],
      ['Cordon', 'Cordón', true],
      ['Punta Carretas', 'Pocitos', false],
      [null, 'Pocitos', true],
      ['Pocitos', null, true],
    ])('%s / %s → %s', (suburb, official, expected) => {
      expect(neighborhoodConsistent(suburb, official)).toBe(expected);
    });
  });
});
