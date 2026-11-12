import { readFileSync } from 'fs';
import { join } from 'path';
import { pointInMultiPolygon, type PolygonRings } from './geometry';
import {
  cityBounds,
  displayCollection,
  availableCities,
  cityContaining,
  getCity,
  listNeighborhoods,
  neighborhoodAt,
} from './neighborhoods';

const MVD = 'uy-montevideo';

describe('barrios de Montevideo (límites oficiales)', () => {
  it('los 62 barrios del INE, con fuente y licencia registradas', () => {
    expect(listNeighborhoods(MVD)).toHaveLength(62);
    const city = getCity(MVD)!;
    expect(city.source.publisher).toBe('Intendencia de Montevideo');
    expect(city.source.license).toContain('640/10');
    expect(listNeighborhoods(MVD).map((n) => n.name)).toEqual(
      expect.arrayContaining([
        'Pocitos',
        'Punta Carretas',
        'Cordón',
        'Centro',
        'Parque Batlle, Villa Dolores',
      ]),
    );
  });

  it.each([
    ['Av. Brasil 2800', -34.9105, -56.1505, 'Pocitos'],
    ['Plaza Independencia', -34.9067, -56.199, 'Ciudad Vieja'],
    ['Terminal Tres Cruces', -34.8939, -56.1664, 'Tres Cruces'],
    ['Palacio Legislativo', -34.8914, -56.1872, 'Aguada'],
    ['Fortaleza del Cerro', -34.8889, -56.2597, 'Cerro'],
    ['18 de Julio y Ejido', -34.9036, -56.1866, 'Centro'],
    ['Shopping Punta Carretas', -34.9235, -56.159, 'Punta Carretas'],
  ])('%s cae en %s', (_label, lat, lng, name) => {
    expect(neighborhoodAt(MVD, { lat, lng })?.name).toBe(name);
  });

  it('el mar, otra ciudad o fuera del departamento no tienen barrio', () => {
    expect(neighborhoodAt(MVD, { lat: -34.93, lng: -56.17 })).toBeNull();
    expect(neighborhoodAt(MVD, { lat: -34.82, lng: -55.95 })).toBeNull();
    expect(neighborhoodAt(MVD, { lat: -34.6037, lng: -58.3816 })).toBeNull();
  });

  it('ciudad del local: solo la que lo contiene; por cercanía, ninguna', () => {
    expect(cityContaining({ lat: -34.9105, lng: -56.1505 })?.id).toBe(MVD);
    // Ciudad de la Costa y Las Piedras están cerca, pero no son Montevideo:
    // si quieren repartir ahí, eligen la ciudad a mano.
    expect(cityContaining({ lat: -34.82, lng: -55.95 })).toBeNull();
    expect(cityContaining({ lat: -34.7268, lng: -56.2196 })).toBeNull();
    expect(cityContaining({ lat: -34.6037, lng: -58.3816 })).toBeNull();
    expect(availableCities()).toEqual([
      { id: MVD, name: 'Montevideo', country: 'UY', region: 'Montevideo' },
    ]);
  });

  it('los barrios no se pisan: ningún punto interior cae en dos', () => {
    const raw = JSON.parse(
      readFileSync(join(__dirname, 'data', 'uy-montevideo.json'), 'utf8'),
    ) as { neighborhoods: { id: string; polygons: PolygonRings[] }[] };
    const [minLng, minLat, maxLng, maxLat] = cityBounds(MVD)!;
    let inside = 0;
    let doubled = 0;
    const steps = 70;
    for (let i = 1; i < steps; i++) {
      for (let j = 1; j < steps; j++) {
        const point = {
          lng: minLng + ((maxLng - minLng) * i) / steps,
          lat: minLat + ((maxLat - minLat) * j) / steps,
        };
        const hits = raw.neighborhoods.filter((n) =>
          pointInMultiPolygon(point, n.polygons),
        ).length;
        if (hits > 0) inside++;
        if (hits > 1) doubled++;
      }
    }
    expect(inside).toBeGreaterThan(1500);
    expect(doubled).toBe(0);
  });

  it('el mapa dibujado (simplificado) coincide con los límites que decide el servidor', () => {
    const display = displayCollection(MVD)!;
    const [minLng, minLat, maxLng, maxLat] = cityBounds(MVD)!;
    let compared = 0;
    let agree = 0;
    const steps = 60;
    for (let i = 1; i < steps; i++) {
      for (let j = 1; j < steps; j++) {
        const point = {
          lng: minLng + ((maxLng - minLng) * i) / steps,
          lat: minLat + ((maxLat - minLat) * j) / steps,
        };
        const full = neighborhoodAt(MVD, point)?.id ?? null;
        if (!full) continue;
        compared++;
        const drawn = display.features.find((f) =>
          pointInMultiPolygon(point, f.geometry.coordinates),
        )?.properties.id;
        if (drawn === full) agree++;
      }
    }
    expect(compared).toBeGreaterThan(1000);
    expect(agree / compared).toBeGreaterThan(0.99);
  });

  it('para dibujar pesa poco y trae solo id y nombre', () => {
    const display = displayCollection(MVD)!;
    expect(display.features).toHaveLength(62);
    expect(Object.keys(display.features[0].properties)).toEqual(['id', 'name']);
    expect(JSON.stringify(display).length).toBeLessThan(150_000);
  });
});
