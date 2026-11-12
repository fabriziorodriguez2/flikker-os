import type { CommerceZone, Position } from "../commerce-view";

/** Límites que encuadran un conjunto de puntos, para centrar un mapa. */
export function boundsOf(points: Position[]): [Position, Position] | null {
  if (points.length === 0) return null;
  let [minLng, minLat] = points[0];
  let [maxLng, maxLat] = points[0];
  for (const [lng, lat] of points) {
    minLng = Math.min(minLng, lng);
    maxLng = Math.max(maxLng, lng);
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
  }
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

export function formatMoney(currency: string, value: number): string {
  return `${currency} ${new Intl.NumberFormat("es-UY", { maximumFractionDigits: 2 }).format(value)}`;
}

/** Condiciones de un barrio (o zona), en una línea, para el resumen. */
export function zoneSummary(zone: CommerceZone, currency: string): string {
  const parts = [zone.fee === 0 ? "Envío gratis" : `Envío ${formatMoney(currency, zone.fee)}`];
  if (zone.minOrderAmount) parts.push(`mínimo ${formatMoney(currency, zone.minOrderAmount)}`);
  if (zone.etaMinMinutes && zone.etaMaxMinutes) {
    parts.push(`${zone.etaMinMinutes}–${zone.etaMaxMinutes} min`);
  } else if (zone.etaMaxMinutes || zone.etaMinMinutes) {
    parts.push(`~${zone.etaMaxMinutes ?? zone.etaMinMinutes} min`);
  }
  if (zone.freeShippingFrom) parts.push(`gratis desde ${formatMoney(currency, zone.freeShippingFrom)}`);
  return parts.join(" · ");
}
