import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  approximateIntersection,
  classifyCandidate,
  type GeocodePrecision,
  parseIntersection,
  type StreetPoint,
} from './geocode-quality';

/**
 * Geocodificación (texto → coordenadas) detrás de una interfaz propia, para
 * que Commerce no quede atado a un proveedor. Se elige por entorno:
 *
 *   COMMERCE_GEOCODER=geoapify   Geoapify (datos OpenStreetMap). Plan gratuito:
 *                                3.000 búsquedas/día, 5/s, uso comercial
 *                                permitido, atribución obligatoria
 *                                ("Powered by Geoapify" + OpenStreetMap).
 *                                Clave en GEOAPIFY_API_KEY.
 *   COMMERCE_GEOCODER=google     Google Places (Text Search). Reusa
 *                                GOOGLE_PLACES_API_KEY. Pago por búsqueda.
 *   COMMERCE_GEOCODER=nominatim  Nominatim público. ≤ 1 búsqueda/s, sin
 *                                autocompletar: solo desarrollo.
 *   COMMERCE_GEOCODER=none       Sin búsqueda: el dueño ubica el pin a mano.
 *
 * Sin variable: Geoapify si hay clave; si no, Google si hay clave; si no,
 * Nominatim fuera de producción; en producción, ninguno.
 *
 * Corre siempre en el backend: la clave nunca llega al browser y el
 * resultado es solo una sugerencia (el pin se ajusta a mano).
 */

export interface GeocodeResult {
  label: string;
  lat: number;
  lng: number;
  addressLine: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  /** 0-1 si el proveedor lo informa (Geoapify). */
  confidence?: number | null;
  /** EXACT: se puede usar tal cual. APPROXIMATE: el dueño confirma o ajusta el pin. */
  precision: GeocodePrecision;
  /** Tipo informado por el proveedor (building, street, amenity…). */
  resultType: string | null;
  /** Barrio según el proveedor, para contrastar con el barrio oficial. */
  suburb: string | null;
  /** INTERSECTION: esquina aproximada calculada a partir de las dos calles. */
  kind: 'ADDRESS' | 'INTERSECTION';
}

export type GeocoderName = 'geoapify' | 'google' | 'nominatim' | 'none';

export interface GeocoderProvider {
  readonly name: GeocoderName;
  search(
    query: string,
    countryCode: string | null,
    near?: { lat: number; lng: number } | null,
  ): Promise<GeocodeResult[]>;
  /**
   * Puntos de una calle (búsqueda por tipo calle). Si el proveedor lo
   * ofrece, se usa para aproximar esquinas; si no, las esquinas no se
   * resuelven y se pide marcarlas a mano.
   */
  searchStreet?(
    street: string,
    countryCode: string | null,
    near?: { lat: number; lng: number } | null,
  ): Promise<StreetPoint[]>;
}

/** Lo que hay que mostrar junto a los resultados de cada proveedor. */
export const GEOCODER_ATTRIBUTION: Record<GeocoderName, string | null> = {
  geoapify: 'Powered by Geoapify · © OpenStreetMap contributors',
  google: 'Resultados de Google',
  nominatim: '© OpenStreetMap contributors',
  none: null,
};

const TIMEOUT_MS = 6_000;
const MAX_RESULTS = 5;

async function fetchJson(url: string, init: RequestInit): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

/** Cola que respeta un intervalo mínimo entre llamadas, en todo el proceso. */
function throttler(minIntervalMs: number) {
  let queue: Promise<unknown> = Promise.resolve();
  let lastCallAt = 0;
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(async () => {
      const wait = lastCallAt + minIntervalMs - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      lastCallAt = Date.now();
      return task();
    });
    queue = run.catch(() => undefined);
    return run;
  };
}

interface GeoapifyResult {
  lat?: number;
  lon?: number;
  formatted?: string;
  street?: string;
  housenumber?: string;
  city?: string;
  suburb?: string;
  state?: string;
  country_code?: string;
  result_type?: string;
  rank?: { confidence?: number };
}

export class GeoapifyGeocoder implements GeocoderProvider {
  readonly name = 'geoapify' as const;
  /** El plan gratuito admite 5/s: quedamos debajo. */
  private readonly throttle = throttler(220);
  constructor(private readonly apiKey: string) {}

  /** Arma la URL (sin la clave en logs: se agrega acá y no se registra). */
  static buildParams(
    query: string,
    countryCode: string | null,
    near?: { lat: number; lng: number } | null,
  ): URLSearchParams {
    const params = new URLSearchParams({
      text: query,
      format: 'json',
      lang: 'es',
      limit: String(MAX_RESULTS),
    });
    if (countryCode)
      params.set('filter', `countrycode:${countryCode.toLowerCase()}`);
    if (near) params.set('bias', `proximity:${near.lng},${near.lat}`);
    return params;
  }

  /**
   * Traduce y FILTRA: descarta resultados genéricos (ciudad, barrio,
   * departamento, país) y los de confianza insuficiente; marca exactos y
   * aproximados (C2.0).
   */
  static mapResults(body: unknown): GeocodeResult[] {
    const results =
      (body as { results?: GeoapifyResult[] } | null)?.results ?? [];
    return results.flatMap((r) => {
      if (typeof r.lat !== 'number' || typeof r.lon !== 'number') return [];
      const confidence =
        typeof r.rank?.confidence === 'number' ? r.rank.confidence : null;
      const precision = classifyCandidate({
        resultType: r.result_type ?? null,
        // Geoapify siempre informa confianza; si faltara, es como mínima.
        confidence: confidence ?? 0,
        hasHouseNumber: Boolean(r.housenumber),
      });
      if (!precision) return [];
      return [
        {
          label: r.formatted ?? `${r.lat}, ${r.lon}`,
          lat: r.lat,
          lng: r.lon,
          addressLine: r.street
            ? [r.street, r.housenumber].filter(Boolean).join(' ')
            : null,
          city: r.city ?? null,
          region: r.state ?? null,
          country: r.country_code ? r.country_code.toUpperCase() : null,
          confidence,
          precision,
          resultType: r.result_type ?? null,
          suburb: r.suburb ?? null,
          kind: 'ADDRESS' as const,
        },
      ];
    });
  }

  async searchStreet(
    street: string,
    countryCode: string | null,
    near?: { lat: number; lng: number } | null,
  ): Promise<StreetPoint[]> {
    const params = GeoapifyGeocoder.buildParams(street, countryCode, near);
    params.set('type', 'street');
    params.set('apiKey', this.apiKey);
    const body = (await this.throttle(() =>
      fetchJson(
        `https://api.geoapify.com/v1/geocode/search?${params.toString()}`,
        { headers: { Accept: 'application/json' } },
      ),
    )) as { results?: GeoapifyResult[] } | null;
    return (body?.results ?? []).flatMap((r) =>
      typeof r.lat === 'number' &&
      typeof r.lon === 'number' &&
      r.result_type === 'street' &&
      (r.rank?.confidence ?? 0) >= 0.8
        ? [{ lat: r.lat, lng: r.lon }]
        : [],
    );
  }

  search(
    query: string,
    countryCode: string | null,
    near?: { lat: number; lng: number } | null,
  ) {
    const params = GeoapifyGeocoder.buildParams(query, countryCode, near);
    params.set('apiKey', this.apiKey);
    return this.throttle(async () =>
      GeoapifyGeocoder.mapResults(
        await fetchJson(
          `https://api.geoapify.com/v1/geocode/search?${params.toString()}`,
          { headers: { Accept: 'application/json' } },
        ),
      ),
    );
  }
}

interface GoogleAddressComponent {
  longText?: string;
  shortText?: string;
  types?: string[];
}

export class GooglePlacesGeocoder implements GeocoderProvider {
  readonly name = 'google' as const;
  constructor(private readonly apiKey: string) {}

  async search(query: string, countryCode: string | null) {
    const body = (await fetchJson(
      'https://places.googleapis.com/v1/places:searchText',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': this.apiKey,
          'X-Goog-FieldMask':
            'places.formattedAddress,places.location,places.addressComponents',
        },
        body: JSON.stringify({
          textQuery: query,
          maxResultCount: MAX_RESULTS,
          languageCode: 'es',
          ...(countryCode ? { regionCode: countryCode } : {}),
        }),
      },
    )) as {
      places?: {
        formattedAddress?: string;
        location?: { latitude?: number; longitude?: number };
        addressComponents?: GoogleAddressComponent[];
      }[];
    };
    return (body.places ?? []).flatMap((place) => {
      const lat = place.location?.latitude;
      const lng = place.location?.longitude;
      if (typeof lat !== 'number' || typeof lng !== 'number') return [];
      const find = (type: string) =>
        place.addressComponents?.find((c) => c.types?.includes(type));
      const route = find('route')?.longText;
      const number = find('street_number')?.longText;
      return [
        {
          label: place.formattedAddress ?? `${lat}, ${lng}`,
          lat,
          lng,
          addressLine: route ? [route, number].filter(Boolean).join(' ') : null,
          city:
            find('locality')?.longText ??
            find('administrative_area_level_2')?.longText ??
            null,
          region: find('administrative_area_level_1')?.longText ?? null,
          country: find('country')?.shortText ?? null,
          precision: 'APPROXIMATE' as const,
          resultType: null,
          suburb: find('sublocality')?.longText ?? null,
          kind: 'ADDRESS' as const,
        },
      ];
    });
  }
}

export class NominatimGeocoder implements GeocoderProvider {
  readonly name = 'nominatim' as const;
  /** Política de Nominatim: una búsqueda por segundo como máximo. */
  private readonly throttle = throttler(1_100);

  search(query: string, countryCode: string | null) {
    const params = new URLSearchParams({
      q: query,
      format: 'jsonv2',
      addressdetails: '1',
      limit: String(MAX_RESULTS),
      'accept-language': 'es',
    });
    if (countryCode) params.set('countrycodes', countryCode.toLowerCase());
    return this.throttle(async () => {
      const body = (await fetchJson(
        `https://nominatim.openstreetmap.org/search?${params.toString()}`,
        // Identificación genérica de la aplicación, sin datos de nadie.
        { headers: { 'User-Agent': 'Flikker-Commerce/1.0 (store setup)' } },
      )) as {
        display_name?: string;
        lat?: string;
        lon?: string;
        address?: Record<string, string>;
      }[];
      return (Array.isArray(body) ? body : []).flatMap((item) => {
        const lat = Number(item.lat);
        const lng = Number(item.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
        const a = item.address ?? {};
        const street = a.road ?? a.pedestrian ?? null;
        return [
          {
            label: item.display_name ?? `${lat}, ${lng}`,
            lat,
            lng,
            addressLine: street
              ? [street, a.house_number].filter(Boolean).join(' ')
              : null,
            city: a.city ?? a.town ?? a.village ?? a.suburb ?? null,
            region: a.state ?? null,
            country: a.country_code ? a.country_code.toUpperCase() : null,
            precision: 'APPROXIMATE' as const,
            resultType: null,
            suburb: a.suburb ?? null,
            kind: 'ADDRESS' as const,
          },
        ];
      });
    });
  }
}

export class NoGeocoder implements GeocoderProvider {
  readonly name = 'none' as const;
  search(): Promise<GeocodeResult[]> {
    return Promise.resolve([]);
  }
}

export function createGeocoder(env: NodeJS.ProcessEnv): GeocoderProvider {
  const choice = env.COMMERCE_GEOCODER?.trim().toLowerCase();
  const geoapifyKey = env.GEOAPIFY_API_KEY?.trim();
  const googleKey = env.GOOGLE_PLACES_API_KEY?.trim();
  if (choice === 'none') return new NoGeocoder();
  if (choice === 'nominatim') return new NominatimGeocoder();
  if (choice === 'geoapify') {
    return geoapifyKey ? new GeoapifyGeocoder(geoapifyKey) : new NoGeocoder();
  }
  if (choice === 'google') {
    return googleKey ? new GooglePlacesGeocoder(googleKey) : new NoGeocoder();
  }
  if (geoapifyKey) return new GeoapifyGeocoder(geoapifyKey);
  if (googleKey) return new GooglePlacesGeocoder(googleKey);
  return env.NODE_ENV === 'production'
    ? new NoGeocoder()
    : new NominatimGeocoder();
}

export const GEOCODER = Symbol('COMMERCE_GEOCODER');

/** Defaults de los límites globales (por proceso). */
const DEFAULT_DAILY_LIMIT: Record<GeocoderName, number> = {
  // Debajo de las 3.000 del plan gratuito, con margen para otros usos.
  geoapify: 2_500,
  google: 1_000,
  nominatim: 2_000,
  none: 0,
};
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 1_000;

interface CacheEntry {
  at: number;
  results: GeocodeResult[];
  intersectionUnresolved: boolean;
}

/**
 * Envoltorio inyectable, igual para todos los proveedores:
 *  - limpia la consulta;
 *  - caché en memoria de 24 h para la misma búsqueda (mismo texto, país y
 *    zona): repetir una dirección no gasta otra búsqueda;
 *  - tope global diario (COMMERCE_GEOCODER_DAILY_LIMIT, por proceso): al
 *    llegar, se responde "no disponible" y el dueño ubica el pin a mano;
 *  - nunca propaga un error de red.
 */
@Injectable()
export class GeocodingService {
  private readonly logger = new Logger(GeocodingService.name);
  private readonly cache = new Map<string, CacheEntry>();
  private day = '';
  private usedToday = 0;
  private readonly dailyLimit: number;

  constructor(@Inject(GEOCODER) private readonly provider: GeocoderProvider) {
    const fromEnv = Number(process.env.COMMERCE_GEOCODER_DAILY_LIMIT);
    this.dailyLimit =
      Number.isInteger(fromEnv) && fromEnv >= 0
        ? fromEnv
        : DEFAULT_DAILY_LIMIT[provider.name];
  }

  get providerName() {
    return this.provider.name;
  }

  /** Para monitoreo y tests: cuántas búsquedas reales se hicieron hoy. */
  usage() {
    this.rollDay();
    return {
      provider: this.provider.name,
      usedToday: this.usedToday,
      dailyLimit: this.dailyLimit,
    };
  }

  private rollDay() {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.usedToday = 0;
    }
  }

  async search(
    rawQuery: string,
    countryCode: string | null,
    near?: { lat: number; lng: number } | null,
  ) {
    const provider = this.provider.name;
    const attribution = GEOCODER_ATTRIBUTION[provider];
    const query = rawQuery.trim().replace(/\s+/g, ' ').slice(0, 200);
    if (query.length < 3) return { provider, attribution, results: [] };

    // Zona aproximada (~1 km) en la clave: el sesgo de cercanía cambia el
    // orden de los resultados, pero no hace falta una entrada por metro.
    const nearKey = near
      ? `${near.lat.toFixed(2)},${near.lng.toFixed(2)}`
      : '-';
    const key = `${provider}|${countryCode ?? '-'}|${nearKey}|${query.toLocaleLowerCase('es')}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      return {
        provider,
        attribution,
        results: hit.results,
        intersectionUnresolved: hit.intersectionUnresolved,
        cached: true,
      };
    }

    const intersection = parseIntersection(query);
    // Una esquina cuesta dos búsquedas (una por calle).
    const cost = intersection ? 2 : 1;
    this.rollDay();
    if (provider !== 'none' && this.usedToday + cost > this.dailyLimit) {
      this.logger.warn(
        `Tope diario de geocodificación alcanzado (${provider}: ${this.dailyLimit}).`,
      );
      return {
        provider,
        attribution,
        results: [],
        unavailable: true,
        limitReached: true,
      };
    }

    try {
      let results: GeocodeResult[];
      let intersectionUnresolved = false;
      if (intersection) {
        // Los proveedores no resuelven "Calle A y Calle B" (devuelven la
        // ciudad). Se buscan las dos calles y se acepta la esquina solo si
        // se tocan; si no, se pide marcarla a mano. Nunca el centro.
        if (!this.provider.searchStreet) {
          results = [];
          intersectionUnresolved = true;
        } else {
          if (provider !== 'none') this.usedToday += cost;
          const suffix = intersection.locality
            ? `, ${intersection.locality}`
            : '';
          const [a, b] = await Promise.all([
            this.provider.searchStreet(
              `${intersection.first}${suffix}`,
              countryCode,
              near,
            ),
            this.provider.searchStreet(
              `${intersection.second}${suffix}`,
              countryCode,
              near,
            ),
          ]);
          const corner = approximateIntersection(a, b);
          intersectionUnresolved = !corner;
          results = corner
            ? [
                {
                  label: `${intersection.first} y ${intersection.second}${suffix}`,
                  lat: corner.point.lat,
                  lng: corner.point.lng,
                  addressLine: `${intersection.first} esq. ${intersection.second}`,
                  city: intersection.locality,
                  region: null,
                  country: countryCode,
                  confidence: null,
                  precision: 'APPROXIMATE',
                  resultType: 'intersection',
                  suburb: null,
                  kind: 'INTERSECTION',
                },
              ]
            : [];
        }
      } else {
        if (provider !== 'none') this.usedToday += cost;
        results = (await this.provider.search(query, countryCode, near)).slice(
          0,
          MAX_RESULTS,
        );
      }
      if (this.cache.size >= CACHE_MAX_ENTRIES) {
        const oldest = this.cache.keys().next().value as string | undefined;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(key, { at: Date.now(), results, intersectionUnresolved });
      return { provider, attribution, results, intersectionUnresolved };
    } catch (error) {
      this.logger.warn(
        `Geocodificación falló (${provider}): ${error instanceof Error ? error.message : String(error)}`,
      );
      return { provider, attribution, results: [], unavailable: true };
    }
  }
}
