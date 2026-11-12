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

/**
 * Registro de ciudades con barrios cargados. Sumar una ciudad = generar sus
 * dos archivos con el script y agregar una línea acá: el resto del sistema
 * (selección, cobertura, checkout) no cambia.
 */
const CITY_FILES: Record<string, string> = {
  'uy-montevideo': 'uy-montevideo',
};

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

/** Ciudades con barrios cargados, para que el dueño elija dónde entrega. */
export function availableCities() {
  return cityIds()
    .map((id) => getCity(id))
    .filter((c): c is CityMeta => c !== null)
    .map(({ id, name, country, region }) => ({ id, name, country, region }));
}

/**
 * La ciudad que CONTIENE el punto (cae dentro de uno de sus barrios). Solo
 * sirve para proponerla: un local de otra ciudad no ve barrios ajenos por
 * cercanía; si quiere repartir ahí, la elige a mano.
 */
export function cityContaining(point: {
  lat: number;
  lng: number;
}): CityMeta | null {
  for (const id of cityIds()) {
    if (neighborhoodAt(id, point)) return getCity(id);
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

/** Barrios con su geometría simplificada (estimaciones rápidas, no cobertura). */
export function displayNeighborhoods(cityId: string): Neighborhood[] {
  return load(cityId, true)?.neighborhoods ?? [];
}
