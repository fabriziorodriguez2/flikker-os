/**
 * Selección de barrios y sus condiciones de envío (lado cliente). Lo que
 * vale es lo que guarda y valida el backend; esto arma el pedido y avisa
 * antes de mandar.
 *
 * Modelo: condiciones COMUNES para todos los barrios elegidos y, por barrio,
 * solo lo que el dueño quiera distinto (p. ej. Centro a $140 cuando el resto
 * va a $80). Un campo vacío en un barrio = usa el común.
 */

export const CONDITION_FIELDS = [
  "fee",
  "minOrderAmount",
  "etaMinMinutes",
  "etaMaxMinutes",
  "freeShippingFrom",
] as const;
export type ConditionField = (typeof CONDITION_FIELDS)[number];
export type Conditions = Record<ConditionField, string>;

export const EMPTY_CONDITIONS: Conditions = {
  fee: "",
  minOrderAmount: "",
  etaMinMinutes: "",
  etaMaxMinutes: "",
  freeShippingFrom: "",
};

export interface SavedSelection {
  neighborhoodId: string;
  name: string;
  fee: number;
  minOrderAmount: number | null;
  etaMinMinutes: number | null;
  etaMaxMinutes: number | null;
  freeShippingFrom: number | null;
}

export interface SelectionState {
  /** ids elegidos, en el orden en que se eligieron */
  selected: string[];
  common: Conditions;
  /** Solo lo que cada barrio tiene distinto del común. */
  overrides: Record<string, Partial<Conditions>>;
}

export interface NeighborhoodItem {
  neighborhoodId: string;
  fee: number;
  minOrderAmount: number | null;
  etaMinMinutes: number | null;
  etaMaxMinutes: number | null;
  freeShippingFrom: number | null;
}

const str = (v: number | null) => (v === null ? "" : String(v));

function mostCommon(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = "";
  let bestCount = 0;
  for (const [v, c] of counts) {
    if (c > bestCount) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

/**
 * Reconstruye "común + excepciones" desde lo guardado: el valor más
 * repetido de cada condición es el común; el resto, excepciones.
 */
export function stateFromSaved(saved: SavedSelection[]): SelectionState {
  const common = { ...EMPTY_CONDITIONS };
  for (const field of CONDITION_FIELDS) {
    common[field] = mostCommon(saved.map((s) => str(s[field])));
  }
  const overrides: Record<string, Partial<Conditions>> = {};
  for (const s of saved) {
    const own: Partial<Conditions> = {};
    for (const field of CONDITION_FIELDS) {
      if (str(s[field]) !== common[field]) own[field] = str(s[field]);
    }
    if (Object.keys(own).length > 0) overrides[s.neighborhoodId] = own;
  }
  return { selected: saved.map((s) => s.neighborhoodId), common, overrides };
}

export function toggle(state: SelectionState, id: string): SelectionState {
  return state.selected.includes(id)
    ? { ...state, selected: state.selected.filter((x) => x !== id) }
    : { ...state, selected: [...state.selected, id] };
}

export function selectAll(state: SelectionState, ids: string[]): SelectionState {
  const missing = ids.filter((id) => !state.selected.includes(id));
  return { ...state, selected: [...state.selected, ...missing] };
}

export function clearSelection(state: SelectionState): SelectionState {
  return { ...state, selected: [] };
}

export function setOverride(
  state: SelectionState,
  id: string,
  field: ConditionField,
  value: string,
): SelectionState {
  const own = { ...(state.overrides[id] ?? {}) };
  if (value.trim() === "") delete own[field];
  else own[field] = value;
  const overrides = { ...state.overrides };
  if (Object.keys(own).length === 0) delete overrides[id];
  else overrides[id] = own;
  return { ...state, overrides };
}

/** "Aplicar a todos": la condición común pisa las excepciones de ese campo. */
export function applyCommonToAll(state: SelectionState, field: ConditionField): SelectionState {
  const overrides: Record<string, Partial<Conditions>> = {};
  for (const [id, own] of Object.entries(state.overrides)) {
    const rest = { ...own };
    delete rest[field];
    if (Object.keys(rest).length > 0) overrides[id] = rest;
  }
  return { ...state, overrides };
}

export function effective(state: SelectionState, id: string): Conditions {
  return { ...state.common, ...(state.overrides[id] ?? {}) };
}

function parseMoney(raw: string, label: string, required: boolean): number | null | string {
  const text = raw.trim().replace(",", ".");
  if (!text) return required ? `Falta ${label}.` : null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return `${label[0].toUpperCase()}${label.slice(1)} tiene que ser un número positivo.`;
  if (Math.round(n * 100) / 100 !== n) return `${label[0].toUpperCase()}${label.slice(1)} admite hasta dos decimales.`;
  return n;
}

function parseMinutes(raw: string, label: string): number | null | string {
  const text = raw.trim();
  if (!text) return null;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > 600) return `${label}: entre 1 y 600 minutos.`;
  return n;
}

/**
 * Lo que se manda al backend, o el primer problema (con el barrio, si es
 * de uno en particular).
 */
export function buildItems(
  state: SelectionState,
  names: Record<string, string>,
): { ok: true; items: NeighborhoodItem[] } | { ok: false; error: string } {
  const items: NeighborhoodItem[] = [];
  for (const id of state.selected) {
    const c = effective(state, id);
    const where = state.overrides[id] ? ` (${names[id] ?? id})` : "";
    const fee = parseMoney(c.fee, "la tarifa de envío", true);
    const min = parseMoney(c.minOrderAmount, "el pedido mínimo", false);
    const free = parseMoney(c.freeShippingFrom, "el envío gratis", false);
    const etaMin = parseMinutes(c.etaMinMinutes, "Tiempo mínimo");
    const etaMax = parseMinutes(c.etaMaxMinutes, "Tiempo máximo");
    for (const v of [fee, min, free, etaMin, etaMax]) {
      if (typeof v === "string") return { ok: false, error: `${v}${where}` };
    }
    if (typeof etaMin === "number" && typeof etaMax === "number" && etaMin > etaMax) {
      return { ok: false, error: `El tiempo mínimo no puede ser mayor que el máximo${where}.` };
    }
    items.push({
      neighborhoodId: id,
      fee: fee as number,
      minOrderAmount: min as number | null,
      etaMinMinutes: etaMin as number | null,
      etaMaxMinutes: etaMax as number | null,
      freeShippingFrom: free as number | null,
    });
  }
  return { ok: true, items };
}

/** Búsqueda sin tildes ni mayúsculas: "cordon" encuentra "Cordón". */
export function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

export function filterNeighborhoods<T extends { name: string }>(list: T[], query: string): T[] {
  const q = normalize(query);
  return q ? list.filter((n) => normalize(n.name).includes(q)) : list;
}

export function feeLabel(currency: string, raw: string): string {
  const n = Number(raw.replace(",", "."));
  if (!raw.trim() || !Number.isFinite(n)) return "sin tarifa";
  return n === 0 ? "envío gratis" : `${currency} ${new Intl.NumberFormat("es-UY", { maximumFractionDigits: 2 }).format(n)}`;
}

type Bounds = [number, number, number, number];

function ringArea(ring: number[][]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return Math.abs(sum) / 2;
}

/**
 * Encuadre de la "zona urbana" para la vista ampliada: los barrios más
 * chicos (la mitad de menor superficie, que es donde cuesta tocar) y su
 * rectángulo. Solo cambia lo que se ve: no toca selección ni cobertura.
 */
export function urbanBounds(collection: {
  features: { geometry: { coordinates: number[][][][] } }[];
}): Bounds | null {
  const sized = collection.features.map((f) => ({
    area: f.geometry.coordinates.reduce((a, poly) => a + ringArea(poly[0] ?? []), 0),
    rings: f.geometry.coordinates.map((poly) => poly[0] ?? []),
  }));
  if (sized.length === 0) return null;
  const median = [...sized].sort((a, b) => a.area - b.area)[Math.floor(sized.length / 2)].area;
  const small = sized.filter((s) => s.area <= median);
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const s of small) {
    for (const ring of s.rings) {
      for (const [lng, lat] of ring) {
        minLng = Math.min(minLng, lng);
        maxLng = Math.max(maxLng, lng);
        minLat = Math.min(minLat, lat);
        maxLat = Math.max(maxLat, lat);
      }
    }
  }
  return Number.isFinite(minLng) ? [minLng, minLat, maxLng, maxLat] : null;
}

export interface LegacyPreviewItem {
  neighborhoodId: string;
  name: string;
  coveragePercent: number;
  recommended: boolean;
  fee: number;
  minOrderAmount: number | null;
  etaMinMinutes: number | null;
  etaMaxMinutes: number | null;
  freeShippingFrom: number | null;
  fromZone: string;
}

/**
 * Lo que el dueño confirmó en la vista previa se suma a lo que ya tenía
 * elegido (no lo reemplaza): cada barrio con las condiciones de su zona vieja.
 */
export function applyLegacyPreview(
  state: SelectionState,
  items: LegacyPreviewItem[],
  confirmedIds: string[],
): SelectionState {
  const chosen = items.filter((i) => confirmedIds.includes(i.neighborhoodId));
  if (chosen.length === 0) return state;
  if (state.selected.length === 0) {
    return stateFromSaved(chosen);
  }
  let next = { ...state, overrides: { ...state.overrides } };
  for (const item of chosen) {
    if (!next.selected.includes(item.neighborhoodId)) next = toggle(next, item.neighborhoodId);
    for (const field of CONDITION_FIELDS) {
      next = setOverride(next, item.neighborhoodId, field, str(item[field]));
    }
  }
  return next;
}
