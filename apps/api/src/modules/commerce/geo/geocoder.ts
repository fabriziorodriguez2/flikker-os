import { Inject, Injectable, Logger } from '@nestjs/common';

/**
 * Geocodificación (texto → coordenadas) detrás de una interfaz propia, para
 * que Commerce no quede atado a un proveedor. Se elige por entorno:
 *
 *   COMMERCE_GEOCODER=google     Google Places (Text Search). Reusa
 *                                GOOGLE_PLACES_API_KEY. Pago por búsqueda.
 *   COMMERCE_GEOCODER=nominatim  OpenStreetMap Nominatim público. Gratis, pero
 *                                su política exige ≤ 1 búsqueda/s, sin
 *                                autocompletar y con atribución: sirve para
 *                                desarrollo y volúmenes chicos, no para
 *                                producción con tráfico.
 *   COMMERCE_GEOCODER=none       Sin búsqueda: el dueño ubica el pin a mano.
 *
 * Sin variable: Google si hay clave; si no, Nominatim fuera de producción;
 * en producción, ninguno (nunca un proveedor gratuito por accidente).
 *
 * La búsqueda corre siempre en el backend: la clave nunca llega al browser y
 * lo que vuelve es solo una sugerencia; el punto final lo confirma el dueño.
 */

export interface GeocodeResult {
  label: string;
  lat: number;
  lng: number;
  addressLine: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
}

export interface GeocoderProvider {
  readonly name: 'google' | 'nominatim' | 'none';
  search(query: string, countryCode: string | null): Promise<GeocodeResult[]>;
}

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
        },
      ];
    });
  }
}

export class NominatimGeocoder implements GeocoderProvider {
  readonly name = 'nominatim' as const;
  private queue: Promise<unknown> = Promise.resolve();
  private lastCallAt = 0;

  /** Una búsqueda por segundo como máximo, en todo el proceso. */
  private throttle<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const wait = this.lastCallAt + 1_100 - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastCallAt = Date.now();
      return task();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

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
  const key = env.GOOGLE_PLACES_API_KEY?.trim();
  if (choice === 'none') return new NoGeocoder();
  if (choice === 'nominatim') return new NominatimGeocoder();
  if (choice === 'google')
    return key ? new GooglePlacesGeocoder(key) : new NoGeocoder();
  if (key) return new GooglePlacesGeocoder(key);
  return env.NODE_ENV === 'production'
    ? new NoGeocoder()
    : new NominatimGeocoder();
}

export const GEOCODER = Symbol('COMMERCE_GEOCODER');

/** Envoltorio inyectable: limpia la consulta y nunca propaga un error de red. */
@Injectable()
export class GeocodingService {
  private readonly logger = new Logger(GeocodingService.name);
  constructor(@Inject(GEOCODER) private readonly provider: GeocoderProvider) {}

  get providerName() {
    return this.provider.name;
  }

  async search(rawQuery: string, countryCode: string | null) {
    const query = rawQuery.trim().replace(/\s+/g, ' ').slice(0, 200);
    if (query.length < 3) return { provider: this.provider.name, results: [] };
    try {
      const results = await this.provider.search(query, countryCode);
      return {
        provider: this.provider.name,
        results: results.slice(0, MAX_RESULTS),
      };
    } catch (error) {
      this.logger.warn(
        `Geocodificación falló (${this.provider.name}): ${error instanceof Error ? error.message : String(error)}`,
      );
      return { provider: this.provider.name, results: [], unavailable: true };
    }
  }
}
