/**
 * Geometría de zonas de reparto, en TypeScript puro (sin dependencias).
 *
 * Formato: GeoJSON. Las posiciones son [lng, lat] y los anillos están
 * cerrados (el primer punto se repite al final). Para medir y comparar se
 * proyecta localmente a metros (equirectangular alrededor del primer
 * punto): sobra precisión a escala de una ciudad y es determinístico.
 */

export type Position = [number, number]; // [lng, lat]

export interface GeoJsonPolygon {
  type: 'Polygon';
  coordinates: Position[][];
}

export const EARTH_RADIUS_M = 6_371_008.8;
export const CIRCLE_SEGMENTS = 64;
export const MIN_POLYGON_VERTICES = 3;
export const MAX_POLYGON_VERTICES = 100;
export const MIN_RADIUS_M = 100;
export const MAX_RADIUS_M = 30_000;
/** Una zona más chica que esto es casi seguro un error de dibujo. */
export const MIN_ZONE_AREA_M2 = 2_000;
/** Ningún vértice puede quedar a más de esto del local. */
export const MAX_DISTANCE_FROM_STORE_M = 60_000;

export function isValidLatLng(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

const toRad = (deg: number) => (deg * Math.PI) / 180;
const toDeg = (rad: number) => (rad * 180) / Math.PI;

/** Distancia en metros entre dos puntos (haversine). */
export function distanceMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Punto a `distance` metros de `center` con rumbo `bearingDeg`. */
function destination(
  center: { lat: number; lng: number },
  distance: number,
  bearingDeg: number,
): Position {
  const δ = distance / EARTH_RADIUS_M;
  const θ = toRad(bearingDeg);
  const φ1 = toRad(center.lat);
  const λ1 = toRad(center.lng);
  const φ2 = Math.asin(
    Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ),
  );
  const λ2 =
    λ1 +
    Math.atan2(
      Math.sin(θ) * Math.sin(δ) * Math.cos(φ1),
      Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2),
    );
  return [round6(toDeg(λ2)), round6(toDeg(φ2))];
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Polígono que aproxima un círculo. Determinístico para el mismo input. */
export function circlePolygon(
  center: { lat: number; lng: number },
  radiusMeters: number,
  segments = CIRCLE_SEGMENTS,
): GeoJsonPolygon {
  const ring: Position[] = [];
  for (let i = 0; i < segments; i++) {
    ring.push(destination(center, radiusMeters, (360 / segments) * i));
  }
  ring.push(ring[0]);
  return { type: 'Polygon', coordinates: [ring] };
}

/** Cierra el anillo si no lo estaba y redondea a 6 decimales (~10 cm). */
export function normalizeRing(ring: Position[]): Position[] {
  const rounded = ring.map(
    ([lng, lat]) => [round6(lng), round6(lat)] as Position,
  );
  const first = rounded[0];
  const last = rounded[rounded.length - 1];
  if (first && last && (first[0] !== last[0] || first[1] !== last[1])) {
    rounded.push([first[0], first[1]]);
  }
  return rounded;
}

interface XY {
  x: number;
  y: number;
}

function projector(origin: Position) {
  const cosLat = Math.cos(toRad(origin[1]));
  return ([lng, lat]: Position): XY => ({
    x: toRad(lng - origin[0]) * EARTH_RADIUS_M * cosLat,
    y: toRad(lat - origin[1]) * EARTH_RADIUS_M,
  });
}

/** Área en m² de un anillo cerrado (shoelace sobre la proyección local). */
export function ringAreaM2(ring: Position[]): number {
  if (ring.length < 4) return 0;
  const project = projector(ring[0]);
  const pts = ring.map(project);
  let sum = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    sum += pts[i].x * pts[i + 1].y - pts[i + 1].x * pts[i].y;
  }
  return Math.abs(sum) / 2;
}

function orientation(p: XY, q: XY, r: XY): number {
  const v = (q.y - p.y) * (r.x - q.x) - (q.x - p.x) * (r.y - q.y);
  if (Math.abs(v) < 1e-9) return 0;
  return v > 0 ? 1 : 2;
}

function onSegment(p: XY, q: XY, r: XY): boolean {
  return (
    q.x <= Math.max(p.x, r.x) + 1e-9 &&
    q.x >= Math.min(p.x, r.x) - 1e-9 &&
    q.y <= Math.max(p.y, r.y) + 1e-9 &&
    q.y >= Math.min(p.y, r.y) - 1e-9
  );
}

function segmentsIntersect(p1: XY, q1: XY, p2: XY, q2: XY): boolean {
  const o1 = orientation(p1, q1, p2);
  const o2 = orientation(p1, q1, q2);
  const o3 = orientation(p2, q2, p1);
  const o4 = orientation(p2, q2, q1);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(p1, p2, q1)) return true;
  if (o2 === 0 && onSegment(p1, q2, q1)) return true;
  if (o3 === 0 && onSegment(p2, p1, q2)) return true;
  if (o4 === 0 && onSegment(p2, q1, q2)) return true;
  return false;
}

/** ¿El anillo se corta a sí mismo? (aristas no adyacentes que se tocan) */
export function isSelfIntersecting(ring: Position[]): boolean {
  const project = projector(ring[0]);
  const pts = ring.map(project);
  const n = pts.length - 1; // aristas
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (adjacent) continue;
      if (segmentsIntersect(pts[i], pts[i + 1], pts[j], pts[j + 1]))
        return true;
    }
  }
  // Vértices repetidos (no consecutivos) también cuentan como cruce.
  const seen = new Set<string>();
  for (let i = 0; i < n; i++) {
    const key = `${ring[i][0]},${ring[i][1]}`;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

/** Ray casting. Un punto exactamente en el borde cuenta como adentro. */
export function pointInRing(
  point: { lat: number; lng: number },
  ring: Position[],
): boolean {
  const project = projector(ring[0]);
  const p = project([point.lng, point.lat]);
  const pts = ring.map(project);
  let inside = false;
  for (let i = 0, j = pts.length - 2; i < pts.length - 1; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (orientation(a, p, b) === 0 && onSegment(a, p, b)) return true;
    const crosses =
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

/** ¿Dos zonas comparten superficie (o se tocan)? */
export function ringsOverlap(a: Position[], b: Position[]): boolean {
  const project = projector(a[0]);
  const pa = a.map(project);
  const pb = b.map(project);
  for (let i = 0; i < pa.length - 1; i++) {
    for (let j = 0; j < pb.length - 1; j++) {
      if (segmentsIntersect(pa[i], pa[i + 1], pb[j], pb[j + 1])) return true;
    }
  }
  const [aLng, aLat] = a[0];
  const [bLng, bLat] = b[0];
  return (
    pointInRing({ lat: aLat, lng: aLng }, b) ||
    pointInRing({ lat: bLat, lng: bLng }, a)
  );
}

export type PolygonProblem =
  | 'NOT_A_POLYGON'
  | 'TOO_FEW_VERTICES'
  | 'TOO_MANY_VERTICES'
  | 'INVALID_COORDINATES'
  | 'SELF_INTERSECTING'
  | 'TOO_SMALL'
  | 'TOO_FAR_FROM_STORE';

export const POLYGON_PROBLEM_MESSAGES: Record<PolygonProblem, string> = {
  NOT_A_POLYGON: 'La zona tiene que ser un área cerrada.',
  TOO_FEW_VERTICES: 'Marcá al menos 3 puntos para formar la zona.',
  TOO_MANY_VERTICES: `La zona puede tener hasta ${MAX_POLYGON_VERTICES} puntos.`,
  INVALID_COORDINATES: 'Hay un punto de la zona con coordenadas inválidas.',
  SELF_INTERSECTING:
    'El borde de la zona se cruza consigo mismo. Ajustá los puntos.',
  TOO_SMALL: 'La zona es demasiado chica. Agrandala un poco.',
  TOO_FAR_FROM_STORE: 'La zona queda demasiado lejos de tu local.',
};

/**
 * Valida y normaliza un polígono dibujado. Devuelve el polígono listo para
 * guardar o el primer problema encontrado. Solo un anillo exterior: las
 * zonas no tienen huecos.
 */
export function validatePolygon(
  input: unknown,
  store: { lat: number; lng: number } | null,
):
  | { ok: true; polygon: GeoJsonPolygon }
  | { ok: false; problem: PolygonProblem } {
  if (
    !input ||
    typeof input !== 'object' ||
    (input as { type?: unknown }).type !== 'Polygon' ||
    !Array.isArray((input as { coordinates?: unknown }).coordinates)
  ) {
    return { ok: false, problem: 'NOT_A_POLYGON' };
  }
  const rings = (input as { coordinates: unknown[] }).coordinates;
  if (rings.length !== 1 || !Array.isArray(rings[0])) {
    return { ok: false, problem: 'NOT_A_POLYGON' };
  }
  const raw = rings[0] as unknown[];
  for (const pos of raw) {
    if (
      !Array.isArray(pos) ||
      pos.length < 2 ||
      !isValidLatLng(pos[1], pos[0])
    ) {
      return { ok: false, problem: 'INVALID_COORDINATES' };
    }
  }
  const ring = normalizeRing(
    raw.map((pos) => [(pos as number[])[0], (pos as number[])[1]] as Position),
  );
  const vertices = ring.length - 1;
  if (vertices < MIN_POLYGON_VERTICES)
    return { ok: false, problem: 'TOO_FEW_VERTICES' };
  if (vertices > MAX_POLYGON_VERTICES)
    return { ok: false, problem: 'TOO_MANY_VERTICES' };
  if (isSelfIntersecting(ring))
    return { ok: false, problem: 'SELF_INTERSECTING' };
  if (ringAreaM2(ring) < MIN_ZONE_AREA_M2)
    return { ok: false, problem: 'TOO_SMALL' };
  if (
    store &&
    ring.some(
      ([lng, lat]) =>
        distanceMeters(store, { lat, lng }) > MAX_DISTANCE_FROM_STORE_M,
    )
  ) {
    return { ok: false, problem: 'TOO_FAR_FROM_STORE' };
  }
  return { ok: true, polygon: { type: 'Polygon', coordinates: [ring] } };
}

export interface ZoneForResolution {
  id: string;
  active: boolean;
  priority: number;
  createdAt: Date;
  ring: Position[];
}

/**
 * Regla determinística de superposición: entre las zonas ACTIVAS que
 * contienen el punto, gana la de menor `priority`; empate → la más vieja
 * (`createdAt`); empate → menor `id`. Así cualquier dirección tiene una
 * sola tarifa, sin importar el orden en que vengan las zonas.
 */
export function compareZonePrecedence(
  a: Pick<ZoneForResolution, 'priority' | 'createdAt' | 'id'>,
  b: Pick<ZoneForResolution, 'priority' | 'createdAt' | 'id'>,
): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  const t = a.createdAt.getTime() - b.createdAt.getTime();
  if (t !== 0) return t;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function resolveZone<Z extends ZoneForResolution>(
  point: { lat: number; lng: number },
  zones: Z[],
): Z | null {
  const matching = zones
    .filter((zone) => zone.active && pointInRing(point, zone.ring))
    .sort(compareZonePrecedence);
  return matching[0] ?? null;
}

/** Un polígono con huecos: `[exterior, ...huecos]`. */
export type PolygonRings = Position[][];

/** Adentro del exterior y fuera de todos los huecos. */
export function pointInPolygonRings(
  point: { lat: number; lng: number },
  rings: PolygonRings,
): boolean {
  if (rings.length === 0 || !pointInRing(point, rings[0])) return false;
  return !rings.slice(1).some((hole) => pointInRing(point, hole));
}

export function pointInMultiPolygon(
  point: { lat: number; lng: number },
  polygons: PolygonRings[],
): boolean {
  return polygons.some((rings) => pointInPolygonRings(point, rings));
}

export type BBox = [number, number, number, number]; // minLng, minLat, maxLng, maxLat

export function bboxOf(polygons: PolygonRings[]): BBox {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const rings of polygons) {
    for (const [lng, lat] of rings[0] ?? []) {
      minLng = Math.min(minLng, lng);
      maxLng = Math.max(maxLng, lng);
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
    }
  }
  return [minLng, minLat, maxLng, maxLat];
}

export function inBBox(
  point: { lat: number; lng: number },
  b: BBox,
  marginDeg = 0,
): boolean {
  return (
    point.lng >= b[0] - marginDeg &&
    point.lng <= b[2] + marginDeg &&
    point.lat >= b[1] - marginDeg &&
    point.lat <= b[3] + marginDeg
  );
}
