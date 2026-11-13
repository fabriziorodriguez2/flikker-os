import {
  createGeocoder,
  GEOCODER_ATTRIBUTION,
  GeoapifyGeocoder,
  type GeocoderProvider,
  GeocodingService,
} from './geocoder';

/** Respuesta con la forma que documenta Geoapify (format=json). No es una captura real. */
const GEOAPIFY_BODY = {
  results: [
    {
      lat: -34.9104,
      lon: -56.1503,
      formatted: 'Avenida Brasil 2800, 11300 Montevideo, Uruguay',
      street: 'Avenida Brasil',
      housenumber: '2800',
      city: 'Montevideo',
      suburb: 'Pocitos',
      state: 'Montevideo',
      country_code: 'uy',
      result_type: 'building',
      rank: { confidence: 1 },
    },
    { lat: 'x', lon: null },
    // Lo que devolvió Geoapify para "Rambla Gandhi y Ellauri" en la prueba real.
    {
      lat: -34.83346,
      lon: -56.16735,
      formatted: 'Montevideo, MO, Uruguay',
      city: 'Montevideo',
      country_code: 'uy',
      result_type: 'city',
      rank: { confidence: 0.5 },
    },
  ],
};

describe('Geoapify', () => {
  it('pide solo Uruguay, en español, con sesgo al local y sin la clave en los parámetros base', () => {
    const params = GeoapifyGeocoder.buildParams('Brasil 2800', 'UY', {
      lat: -34.91,
      lng: -56.15,
    });
    expect(Object.fromEntries(params)).toEqual({
      text: 'Brasil 2800',
      format: 'json',
      lang: 'es',
      limit: '5',
      filter: 'countrycode:uy',
      bias: 'proximity:-56.15,-34.91',
    });
  });

  it('traduce, descarta sin coordenadas y nunca devuelve el centro de la ciudad', () => {
    expect(GeoapifyGeocoder.mapResults(GEOAPIFY_BODY)).toEqual([
      {
        label: 'Avenida Brasil 2800, 11300 Montevideo, Uruguay',
        lat: -34.9104,
        lng: -56.1503,
        addressLine: 'Avenida Brasil 2800',
        city: 'Montevideo',
        region: 'Montevideo',
        country: 'UY',
        confidence: 1,
        precision: 'EXACT',
        resultType: 'building',
        suburb: 'Pocitos',
        kind: 'ADDRESS',
      },
    ]);
    expect(GeoapifyGeocoder.mapResults(null)).toEqual([]);
  });

  it('se elige por entorno; sin clave no se usa (nunca un proveedor roto)', () => {
    expect(
      createGeocoder({ GEOAPIFY_API_KEY: 'k' } as NodeJS.ProcessEnv).name,
    ).toBe('geoapify');
    expect(
      createGeocoder({ COMMERCE_GEOCODER: 'geoapify' } as NodeJS.ProcessEnv)
        .name,
    ).toBe('none');
    expect(
      createGeocoder({
        GEOAPIFY_API_KEY: 'k',
        GOOGLE_PLACES_API_KEY: 'g',
      } as NodeJS.ProcessEnv).name,
    ).toBe('geoapify');
    expect(
      createGeocoder({
        COMMERCE_GEOCODER: 'google',
        GOOGLE_PLACES_API_KEY: 'g',
      } as NodeJS.ProcessEnv).name,
    ).toBe('google');
    expect(
      createGeocoder({ NODE_ENV: 'production' } as NodeJS.ProcessEnv).name,
    ).toBe('none');
  });

  it('atribución obligatoria de Geoapify y OpenStreetMap', () => {
    expect(GEOCODER_ATTRIBUTION.geoapify).toContain('Powered by Geoapify');
    expect(GEOCODER_ATTRIBUTION.geoapify).toContain('OpenStreetMap');
  });
});

describe('GeocodingService: caché y tope global', () => {
  const original = process.env.COMMERCE_GEOCODER_DAILY_LIMIT;
  afterEach(() => {
    process.env.COMMERCE_GEOCODER_DAILY_LIMIT = original;
  });

  function fakeProvider() {
    const search = jest
      .fn()
      .mockResolvedValue(GeoapifyGeocoder.mapResults(GEOAPIFY_BODY));
    const provider: GeocoderProvider = { name: 'geoapify', search };
    return { provider, search };
  }

  it('la misma búsqueda no gasta otra llamada (caché), y devuelve la atribución', async () => {
    const { provider, search } = fakeProvider();
    const service = new GeocodingService(provider);
    const near = { lat: -34.9105, lng: -56.1505 };
    const a = await service.search('Av. Brasil 2800', 'UY', near);
    const b = await service.search('  av. brasil   2800 ', 'UY', {
      lat: -34.9106,
      lng: -56.1504,
    });
    expect(search).toHaveBeenCalledTimes(1);
    expect(b).toMatchObject({
      cached: true,
      attribution: expect.stringContaining('Geoapify'),
    });
    expect(a.results[0].city).toBe('Montevideo');
    expect(service.usage()).toMatchObject({ usedToday: 1, dailyLimit: 2500 });
  });

  it('al llegar al tope diario deja de llamar y avisa (el pin manual sigue)', async () => {
    process.env.COMMERCE_GEOCODER_DAILY_LIMIT = '2';
    const { provider, search } = fakeProvider();
    const service = new GeocodingService(provider);
    await service.search('Calle uno 1', 'UY');
    await service.search('Calle dos 2', 'UY');
    const third = await service.search('Calle tres 3', 'UY');
    expect(search).toHaveBeenCalledTimes(2);
    expect(third).toMatchObject({
      results: [],
      unavailable: true,
      limitReached: true,
    });
  });

  it('un error del proveedor no rompe la pantalla y no se guarda en caché', async () => {
    const search = jest
      .fn()
      .mockRejectedValueOnce(new Error('HTTP 503'))
      .mockResolvedValue([]);
    const service = new GeocodingService({ name: 'geoapify', search });
    expect(await service.search('Rambla 123', 'UY')).toMatchObject({
      results: [],
      unavailable: true,
    });
    await service.search('Rambla 123', 'UY');
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('consultas muy cortas no gastan búsquedas', async () => {
    const { provider, search } = fakeProvider();
    const service = new GeocodingService(provider);
    expect((await service.search('ab', 'UY')).results).toEqual([]);
    expect(search).not.toHaveBeenCalled();
  });
});

describe('GeocodingService: esquinas (C2.0)', () => {
  const base = {
    label: 'x',
    addressLine: null,
    city: null,
    region: null,
    country: 'UY',
    confidence: 1,
    resultType: 'building',
    suburb: null,
    kind: 'ADDRESS' as const,
    precision: 'EXACT' as const,
  };

  it('una esquina se busca por las dos calles (2 créditos) y queda aproximada', async () => {
    const search = jest.fn();
    const searchStreet = jest
      .fn()
      .mockResolvedValueOnce([{ lat: -34.9206, lng: -56.1599 }])
      .mockResolvedValueOnce([{ lat: -34.9207, lng: -56.1598 }]);
    const service = new GeocodingService({
      name: 'geoapify',
      search,
      searchStreet,
    });
    const res = await service.search(
      'Rambla Gandhi y Ellauri, Montevideo',
      'UY',
    );
    expect(search).not.toHaveBeenCalled();
    expect(searchStreet).toHaveBeenCalledWith(
      'Rambla Gandhi, Montevideo',
      'UY',
      undefined,
    );
    expect(searchStreet).toHaveBeenCalledWith(
      'Ellauri, Montevideo',
      'UY',
      undefined,
    );
    expect(res.results).toEqual([
      expect.objectContaining({
        kind: 'INTERSECTION',
        precision: 'APPROXIMATE',
        label: 'Rambla Gandhi y Ellauri, Montevideo',
      }),
    ]);
    expect(service.usage().usedToday).toBe(2);
  });

  it('si las calles no se tocan, avisa que no se resolvió (y no devuelve el centro)', async () => {
    const searchStreet = jest
      .fn()
      .mockResolvedValueOnce([{ lat: -34.92178, lng: -56.15048 }])
      .mockResolvedValueOnce([{ lat: -34.90901, lng: -56.15039 }]);
    const service = new GeocodingService({
      name: 'geoapify',
      search: jest.fn(),
      searchStreet,
    });
    const res = await service.search('Rambla Gandhi & Ellauri', 'UY');
    expect(res).toMatchObject({ results: [], intersectionUnresolved: true });
  });

  it('un proveedor sin búsqueda de calles no intenta adivinar esquinas', async () => {
    const search = jest
      .fn()
      .mockResolvedValue([{ ...base, lat: -34.83, lng: -56.16 }]);
    const service = new GeocodingService({ name: 'nominatim', search });
    const res = await service.search('Ellauri esq. Gandhi', 'UY');
    expect(search).not.toHaveBeenCalled();
    expect(res).toMatchObject({ results: [], intersectionUnresolved: true });
  });

  it('una esquina cuenta doble para el tope diario', async () => {
    process.env.COMMERCE_GEOCODER_DAILY_LIMIT = '1';
    const searchStreet = jest.fn().mockResolvedValue([]);
    const service = new GeocodingService({
      name: 'geoapify',
      search: jest.fn(),
      searchStreet,
    });
    const res = await service.search('Ellauri y Gandhi', 'UY');
    expect(searchStreet).not.toHaveBeenCalled();
    expect(res).toMatchObject({ limitReached: true });
    delete process.env.COMMERCE_GEOCODER_DAILY_LIMIT;
  });
});
