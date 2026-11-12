import type { Prisma } from '@prisma/client';
import {
  type BBox,
  pointInMultiPolygon,
  type Position,
  resolveZone,
} from './geo/geometry';
import { displayNeighborhoods } from './geo/neighborhoods';

/** Desde qué porcentaje cubierto se recomienda habilitar el barrio. */
export const RECOMMEND_FROM_PERCENT = 50;
/** Puntos por lado de la grilla de muestreo de cada barrio. */
const GRID = 24;

export interface LegacyZoneForConversion {
  id: string;
  name: string;
  active: boolean;
  priority: number;
  createdAt: Date;
  ring: Position[];
  fee: Prisma.Decimal | number;
  minOrderAmount: Prisma.Decimal | number | null;
  etaMinMinutes: number | null;
  etaMaxMinutes: number | null;
  freeShippingFrom: Prisma.Decimal | number | null;
}

export interface LegacyConversionItem {
  neighborhoodId: string;
  name: string;
  /** Qué parte del barrio cubrían las zonas viejas (0-100). */
  coveragePercent: number;
  recommended: boolean;
  fee: number;
  minOrderAmount: number | null;
  etaMinMinutes: number | null;
  etaMaxMinutes: number | null;
  freeShippingFrom: number | null;
  fromZone: string;
}

const num = (v: Prisma.Decimal | number | null) =>
  v === null ? null : Number(v);

function bboxOfRing(ring: Position[]): BBox {
  let [minLng, minLat] = ring[0] ?? [0, 0];
  let [maxLng, maxLat] = ring[0] ?? [0, 0];
  for (const [lng, lat] of ring) {
    minLng = Math.min(minLng, lng);
    maxLng = Math.max(maxLng, lng);
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
  }
  return [minLng, minLat, maxLng, maxLat];
}

const intersects = (a: BBox, b: BBox) =>
  a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/**
 * Para cada barrio que tocan las zonas viejas: porcentaje cubierto
 * (muestreo con una grilla fija, siempre el mismo resultado) y la zona que
 * cubría la mayor parte, cuyas condiciones se proponen. Determinístico.
 */
export function legacyCoverage(
  cityId: string,
  zones: LegacyZoneForConversion[],
): LegacyConversionItem[] {
  const active = zones.filter((z) => z.active && z.ring.length >= 4);
  if (active.length === 0) return [];
  const zoneBoxes = active.map((z) => bboxOfRing(z.ring));
  const items: LegacyConversionItem[] = [];
  for (const nb of displayNeighborhoods(cityId)) {
    if (!zoneBoxes.some((b) => intersects(b, nb.bbox))) continue;
    const [minLng, minLat, maxLng, maxLat] = nb.bbox;
    let inside = 0;
    let covered = 0;
    const tally = new Map<string, number>();
    for (let i = 0; i < GRID; i++) {
      for (let j = 0; j < GRID; j++) {
        const point = {
          lng: minLng + ((maxLng - minLng) * (i + 0.5)) / GRID,
          lat: minLat + ((maxLat - minLat) * (j + 0.5)) / GRID,
        };
        if (!pointInMultiPolygon(point, nb.polygons)) continue;
        inside++;
        const winner = resolveZone(point, active);
        if (winner) {
          covered++;
          tally.set(winner.id, (tally.get(winner.id) ?? 0) + 1);
        }
      }
    }
    if (inside === 0 || covered === 0) continue;
    const percent = Math.round((covered / inside) * 100);
    if (percent < 1) continue;
    const mainId = [...tally.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    )[0][0];
    const main = active.find((z) => z.id === mainId)!;
    items.push({
      neighborhoodId: nb.id,
      name: nb.name,
      coveragePercent: percent,
      recommended: percent >= RECOMMEND_FROM_PERCENT,
      fee: Number(main.fee),
      minOrderAmount: num(main.minOrderAmount),
      etaMinMinutes: main.etaMinMinutes,
      etaMaxMinutes: main.etaMaxMinutes,
      freeShippingFrom: num(main.freeShippingFrom),
      fromZone: main.name,
    });
  }
  return items.sort(
    (a, b) =>
      b.coveragePercent - a.coveragePercent || a.name.localeCompare(b.name),
  );
}
