import { readFileSync } from 'fs';
import { join } from 'path';
import {
  type BBox,
  bboxOf,
  inBBox,
  pointInMultiPolygon,
  type PolygonRings,
} from './geometry';

/**
 * Catálogo de barrios por ciudad, con límites oficiales versionados en el
 * repo (`data/`, generados con `scripts/build-neighborhoods.cjs`). No hay
 * llamadas a servicios externos: el checkout no depende de que el servidor
 * de la Intendencia esté arriba.
 *
 * Dos versiones por ciudad: la completa decide en qué barrio cae una
 * dirección (servidor); la simplificada solo se dibuja (menos de un píxel de
 * diferencia con la ciudad entera en pantalla).
 *
 * Sumar una ciudad = sumar sus dos archivos y una línea en CITY_FILES.
 */

export interface CitySource {
  name: string;
  publisher: string;
  layer: string;
  license: string;
  url: string;
  downloadedAt: string;
}

export interface CityMeta {
  id: string;
  name: string;
  country: string;
  region: string;
  source: CitySource;
}

interface RawNeighborhood {
  id: string;
  name: string;
  polygons: PolygonRings[];
  code?: string;
  officialName?: string;
}

export interface Neighborhood extends RawNeighborhood {
  bbox: BBox;
}

interface LoadedCity {
  city: CityMeta;
  neighborhoods: Neighborhood[];
  byId: Map<string, Neighborhood>;
  bbox: BBox;
}

const CITY_FILES: Record<string, string> = {
  'uy-montevideo': 'uy-montevideo',
};

/** Hasta qué distancia de la ciudad (≈ 15 km) se ofrece su mapa al local. */
const CITY_MARGIN_DEG = 0.14;

const cache = new Map<string, LoadedCity>();
const displayCache = new Map<string, LoadedCity>();

function load(cityId: string, display: boolean): LoadedCity | null {
  const file = CITY_FILES[cityId];
  if (!file) return null;
  const store = display ? displayCache : cache;
  const cached = store.get(cityId);
  if (cached) return cached;
  const raw = JSON.parse(
    readFileSync(
      join(__dirname, 'data', `${file}${display ? '.display' : ''}.json`),
      'utf8',
    ),
  ) as { city: CityMeta; neighborhoods: RawNeighborhood[] };
  const neighborhoods = raw.neighborhoods.map((n) => ({
    ...n,
    bbox: bboxOf(n.polygons),
  }));
  const loaded: LoadedCity = {
    city: raw.city,
    neighborhoods,
    byId: new Map(neighborhoods.map((n) => [n.id, n])),
    bbox: bboxOf(neighborhoods.flatMap((n) => n.polygons)),
  };
  store.set(cityId, loaded);
  return loaded;
}

export function cityIds(): string[] {
  return Object.keys(CITY_FILES);
}

export function getCity(cityId: string): CityMeta | null {
  return load(cityId, false)?.city ?? null;
}

export function cityBounds(cityId: string): BBox | null {
  return load(cityId, false)?.bbox ?? null;
}

/**
 * La ciudad cuyos barrios se ofrecen al local: la que lo contiene o la que
 * tiene cerca (un local en Ciudad de la Costa puede repartir en Carrasco).
 * Sin datos para esa zona → null: no se inventan límites.
 */
export function findCityForPoint(point: {
  lat: number;
  lng: number;
}): CityMeta | null {
  for (const id of cityIds()) {
    const city = load(id, false);
    if (city && inBBox(point, city.bbox, CITY_MARGIN_DEG)) return city.city;
  }
  return null;
}

export function neighborhoodById(cityId: string, neighborhoodId: string) {
  return load(cityId, false)?.byId.get(neighborhoodId) ?? null;
}

export function listNeighborhoods(cityId: string) {
  return (load(cityId, false)?.neighborhoods ?? []).map(({ id, name }) => ({
    id,
    name,
  }));
}

/**
 * En qué barrio cae un punto, con los límites completos. Si por un borde
 * compartido cae en dos, gana el de menor id: siempre la misma respuesta.
 */
export function neighborhoodAt(
  cityId: string,
  point: { lat: number; lng: number },
): Neighborhood | null {
  const city = load(cityId, false);
  if (!city || !inBBox(point, city.bbox)) return null;
  return (
    city.neighborhoods
      .filter(
        (n) => inBBox(point, n.bbox) && pointInMultiPolygon(point, n.polygons),
      )
      .sort((a, b) => a.id.localeCompare(b.id))[0] ?? null
  );
}

/** GeoJSON para dibujar (versión simplificada). */
export function displayCollection(cityId: string) {
  const city = load(cityId, true);
  if (!city) return null;
  return {
    type: 'FeatureCollection' as const,
    features: city.neighborhoods.map((n) => ({
      type: 'Feature' as const,
      properties: { id: n.id, name: n.name },
      geometry: { type: 'MultiPolygon' as const, coordinates: n.polygons },
    })),
  };
}
