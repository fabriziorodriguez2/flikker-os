/**
 * Calidad de un resultado de geocodificación (C2.0). Reglas surgidas de
 * pruebas reales en Montevideo:
 *  - Una esquina escrita con "y", "&", "and" o "esquina" vuelve como
 *    resultado de CIUDAD (el centro de Montevideo, a ~10 km): nunca se usa.
 *  - Resultados de calle sin número, o con confianza < 0,95, son
 *    aproximados: el dueño confirma o ajusta el pin antes de seguir.
 */

export type GeocodePrecision = 'EXACT' | 'APPROXIMATE';

/** Demasiado genéricos para ubicar un local o una entrega. */
export const GENERIC_RESULT_TYPES = new Set([
  'country',
  'state',
  'county',
  'city',
  'district',
  'suburb',
  'postcode',
  'unknown',
]);

/** Por debajo, el resultado no se ofrece. */
export const MIN_CONFIDENCE = 0.6;
/** Desde acá (y con nivel edificio o número), se acepta como exacto. */
export const EXACT_CONFIDENCE = 0.95;

export interface RawCandidate {
  resultType: string | null;
  confidence: number | null;
  hasHouseNumber: boolean;
}

/**
 * Clasifica un resultado: `null` = descartar. Sin confianza informada
 * (Google, Nominatim), nunca es exacto: el dueño confirma.
 */
export function classifyCandidate(c: RawCandidate): GeocodePrecision | null {
  const type = c.resultType?.toLowerCase() ?? null;
  if (type && GENERIC_RESULT_TYPES.has(type)) return null;
  if (c.confidence === null) return 'APPROXIMATE';
  if (c.confidence < MIN_CONFIDENCE) return null;
  const precise =
    type === 'building' ||
    type === 'amenity' ||
    (type === 'street' && c.hasHouseNumber);
  return precise && c.confidence >= EXACT_CONFIDENCE ? 'EXACT' : 'APPROXIMATE';
}

export interface Intersection {
  first: string;
  second: string;
  /** Lo que venía después de la coma ("Montevideo"), para acotar la búsqueda. */
  locality: string | null;
}

const SEPARATOR =
  /\s+(?:y|e|&|and|esq\.?|esquina(?:\s+con)?)\s+|\s*&\s*|\s*\/\s*/i;

/**
 * "Rambla Gandhi y Ellauri, Montevideo" → { first, second, locality }.
 * Si una parte termina en número de puerta ("Brasil 2800") es una dirección,
 * no una esquina. Calles con números en el nombre ("21 de Setiembre") valen.
 */
export function parseIntersection(query: string): Intersection | null {
  const [main, ...rest] = query.split(',');
  const locality = rest.join(',').trim() || null;
  const parts = main
    .split(SEPARATOR)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length !== 2) return null;
  if (parts.some((p) => /\s\d+\s*[a-z]?$/i.test(p) || p.length < 3)) {
    return null;
  }
  return { first: parts[0], second: parts[1], locality };
}

export interface StreetPoint {
  lat: number;
  lng: number;
}

/** Hasta qué distancia entre puntos de las dos calles se acepta la esquina. */
export const INTERSECTION_MAX_GAP_M = 120;

function meters(a: StreetPoint, b: StreetPoint): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Esquina aproximada a partir de puntos de cada calle: el par más cercano,
 * si está a ≤ 120 m; el punto medio. Si no, `null`: no se inventa.
 */
export function approximateIntersection(
  first: StreetPoint[],
  second: StreetPoint[],
): { point: StreetPoint; gapMeters: number } | null {
  let best: { a: StreetPoint; b: StreetPoint; d: number } | null = null;
  for (const a of first) {
    for (const b of second) {
      const d = meters(a, b);
      if (!best || d < best.d) best = { a, b, d };
    }
  }
  if (!best || best.d > INTERSECTION_MAX_GAP_M) return null;
  return {
    point: {
      lat: (best.a.lat + best.b.lat) / 2,
      lng: (best.a.lng + best.b.lng) / 2,
    },
    gapMeters: Math.round(best.d),
  };
}

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .trim();

/**
 * ¿El barrio que informa el proveedor coincide con el barrio oficial donde
 * cae el punto? Los nombres oficiales pueden juntar barrios ("Parque Batlle,
 * Villa Dolores"), así que alcanza con que una parte coincida. Sin dato del
 * proveedor, no hay contradicción.
 */
export function neighborhoodConsistent(
  providerSuburb: string | null | undefined,
  officialName: string | null | undefined,
): boolean {
  if (!providerSuburb || !officialName) return true;
  const p = norm(providerSuburb);
  return officialName
    .split(/,| y /)
    .map((part) => norm(part))
    .some((part) => part.length > 0 && (p.includes(part) || part.includes(p)));
}
