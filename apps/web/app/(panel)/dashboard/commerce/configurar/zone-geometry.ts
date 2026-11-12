import type { CommerceZone, Position } from "../commerce-view";

/**
 * Geometría del lado del cliente, solo para dibujar mientras el dueño edita.
 * La geometría que vale es la que valida y guarda el backend.
 */

const EARTH_RADIUS_M = 6_371_008.8;
const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

export const MIN_RADIUS_M = 100;
export const MAX_RADIUS_M = 30_000;

export function circleRing(
  center: { lat: number; lng: number },
  radiusMeters: number,
  segments = 64,
): Position[] {
  const ring: Position[] = [];
  const δ = radiusMeters / EARTH_RADIUS_M;
  const φ1 = toRad(center.lat);
  const λ1 = toRad(center.lng);
  for (let i = 0; i < segments; i++) {
    const θ = toRad((360 / segments) * i);
    const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
    const λ2 =
      λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
    ring.push([toDeg(λ2), toDeg(φ2)]);
  }
  ring.push(ring[0]);
  return ring;
}

/** Vértices sin el punto de cierre repetido. */
export function openRing(ring: Position[]): Position[] {
  if (ring.length < 2) return ring;
  const [a, b] = [ring[0], ring[ring.length - 1]];
  return a[0] === b[0] && a[1] === b[1] ? ring.slice(0, -1) : ring;
}

export function closeRing(vertices: Position[]): Position[] {
  return vertices.length === 0 ? [] : [...vertices, vertices[0]];
}

export function centroid(vertices: Position[]): { lat: number; lng: number } {
  const n = vertices.length || 1;
  const sum = vertices.reduce((acc, [lng, lat]) => [acc[0] + lng, acc[1] + lat], [0, 0]);
  return { lng: sum[0] / n, lat: sum[1] / n };
}

/** Mueve toda la zona: el mismo desplazamiento para cada vértice. */
export function translate(vertices: Position[], dLng: number, dLat: number): Position[] {
  return vertices.map(([lng, lat]) => [lng + dLng, lat + dLat]);
}

export function zoneRing(zone: Pick<CommerceZone, "geometry">): Position[] {
  return zone.geometry.coordinates[0] ?? [];
}

/** Límites que encuadran el local y las zonas, para centrar el mapa. */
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

export interface ZoneFormValues {
  name: string;
  fee: string;
  minOrderAmount: string;
  etaMinMinutes: string;
  etaMaxMinutes: string;
  freeShippingFrom: string;
  radiusKm: string;
}

export function zoneToForm(zone: CommerceZone | null): ZoneFormValues {
  const str = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));
  return {
    name: zone?.name ?? "",
    fee: str(zone?.fee),
    minOrderAmount: str(zone?.minOrderAmount),
    etaMinMinutes: str(zone?.etaMinMinutes),
    etaMaxMinutes: str(zone?.etaMaxMinutes),
    freeShippingFrom: str(zone?.freeShippingFrom),
    radiusKm: zone?.radiusMeters ? String(zone.radiusMeters / 1000) : "2",
  };
}

type Parsed = {
  name: string;
  fee: number;
  minOrderAmount: number | null;
  etaMinMinutes: number | null;
  etaMaxMinutes: number | null;
  freeShippingFrom: number | null;
  radiusMeters: number;
};

/** Valida el formulario antes de mandar. El backend vuelve a validar todo. */
export function parseZoneForm(
  form: ZoneFormValues,
): { ok: true; values: Parsed } | { ok: false; error: string } {
  const name = form.name.trim();
  if (!name) return { ok: false, error: "Ponele un nombre a la zona." };
  if (name.length > 60) return { ok: false, error: "El nombre es demasiado largo." };

  const money = (raw: string, label: string, required: boolean) => {
    const text = raw.trim().replace(",", ".");
    if (!text) return required ? { error: `Completá ${label}.` } : { value: null };
    const n = Number(text);
    if (!Number.isFinite(n) || n < 0) return { error: `${label} tiene que ser un número positivo.` };
    if (Math.round(n * 100) / 100 !== n) return { error: `${label} admite hasta dos decimales.` };
    return { value: n };
  };
  const minutes = (raw: string, label: string) => {
    const text = raw.trim();
    if (!text) return { value: null };
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1 || n > 600) return { error: `${label}: entre 1 y 600 minutos.` };
    return { value: n };
  };

  const fee = money(form.fee, "la tarifa de envío", true);
  if ("error" in fee) return { ok: false, error: fee.error! };
  const minOrder = money(form.minOrderAmount, "El pedido mínimo", false);
  if ("error" in minOrder) return { ok: false, error: minOrder.error! };
  const free = money(form.freeShippingFrom, "El envío gratis", false);
  if ("error" in free) return { ok: false, error: free.error! };
  const etaMin = minutes(form.etaMinMinutes, "Tiempo mínimo");
  if ("error" in etaMin) return { ok: false, error: etaMin.error! };
  const etaMax = minutes(form.etaMaxMinutes, "Tiempo máximo");
  if ("error" in etaMax) return { ok: false, error: etaMax.error! };
  if (etaMin.value !== null && etaMax.value !== null && etaMin.value > etaMax.value) {
    return { ok: false, error: "El tiempo mínimo no puede ser mayor que el máximo." };
  }
  const km = Number(form.radiusKm.trim().replace(",", "."));
  const radiusMeters = Math.round(km * 1000);
  if (!Number.isFinite(km) || radiusMeters < MIN_RADIUS_M || radiusMeters > MAX_RADIUS_M) {
    return { ok: false, error: "El radio tiene que estar entre 0,1 y 30 km." };
  }
  return {
    ok: true,
    values: {
      name,
      fee: fee.value!,
      minOrderAmount: minOrder.value,
      etaMinMinutes: etaMin.value,
      etaMaxMinutes: etaMax.value,
      freeShippingFrom: free.value,
      radiusMeters,
    },
  };
}

export function formatMoney(currency: string, value: number): string {
  return `${currency} ${new Intl.NumberFormat("es-UY", { maximumFractionDigits: 2 }).format(value)}`;
}

/** Resumen corto de una zona para la lista y el resumen final. */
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
