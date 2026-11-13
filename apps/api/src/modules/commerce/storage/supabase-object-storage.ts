import {
  assertSafePath,
  type ObjectStorage,
  type PutOptions,
  type SignedUpload,
  StorageError,
} from './object-storage';

/**
 * Supabase Storage por su API REST (sin SDK: menos dependencias, y la API es
 * estable y documentada). Usa la service role key: SOLO backend.
 *
 * Nota sobre vencimientos: la URL firmada de subida de Supabase dura 2 horas
 * y no se puede acortar. El vencimiento corto lo aplica Flikker: una subida
 * completada después de `expiresAt` se rechaza y su archivo se borra.
 */
export class SupabaseObjectStorage implements ObjectStorage {
  readonly name = 'supabase' as const;
  /** Documentado por Supabase: "They are valid for 2 hours." */
  readonly signedUploadValiditySeconds = 2 * 60 * 60;
  private readonly base: string;

  constructor(
    url: string,
    private readonly serviceKey: string,
    readonly privateBucket: string,
    readonly publicBucket: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 15_000,
  ) {
    this.base = `${url.replace(/\/+$/, '')}/storage/v1`;
  }

  private headers(extra: Record<string, string> = {}) {
    return {
      Authorization: `Bearer ${this.serviceKey}`,
      apikey: this.serviceKey,
      ...extra,
    };
  }

  private async request(
    path: string,
    init: RequestInit,
    allow404 = false,
  ): Promise<Response | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.base}${path}`, {
        ...init,
        signal: controller.signal,
      });
    } catch (error) {
      // Red caída o timeout: reintentable. Nunca se incluye la clave en el mensaje.
      throw new StorageError(
        `Storage no respondió (${error instanceof Error ? error.name : 'error'})`,
        true,
      );
    } finally {
      clearTimeout(timer);
    }
    if (allow404 && (response.status === 404 || response.status === 400)) {
      // Supabase devuelve 400 "Object not found" en algunas rutas.
      const text = await response.text().catch(() => '');
      if (response.status === 404 || /not.?found/i.test(text)) return null;
      throw new StorageError(`Storage respondió 400`, false, 400);
    }
    if (!response.ok) {
      throw new StorageError(
        `Storage respondió ${response.status}`,
        response.status >= 500 || response.status === 429,
        response.status,
      );
    }
    return response;
  }

  private objectPath(bucket: string, path: string) {
    assertSafePath(bucket);
    assertSafePath(path);
    return `${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  async createSignedUpload(
    bucket: string,
    path: string,
    opts: { contentType: string; maxBytes: number; expiresInSeconds: number },
  ): Promise<SignedUpload> {
    const response = await this.request(
      `/object/upload/sign/${this.objectPath(bucket, path)}`,
      {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json' }),
        body: '{}',
      },
    );
    const body = (await response!.json()) as { url?: string };
    if (!body.url)
      throw new StorageError('Storage no devolvió la URL de subida', true);
    return {
      url: `${this.base}${body.url.startsWith('/') ? '' : '/'}${body.url}`,
      method: 'PUT',
      headers: { 'Content-Type': opts.contentType, 'x-upsert': 'false' },
      expiresAt: new Date(Date.now() + opts.expiresInSeconds * 1000),
    };
  }

  async download(bucket: string, path: string): Promise<Buffer | null> {
    const response = await this.request(
      `/object/authenticated/${this.objectPath(bucket, path)}`,
      { method: 'GET', headers: this.headers() },
      true,
    );
    if (!response) return null;
    return Buffer.from(await response.arrayBuffer());
  }

  async put(
    bucket: string,
    path: string,
    bytes: Buffer,
    opts: PutOptions,
  ): Promise<void> {
    await this.request(`/object/${this.objectPath(bucket, path)}`, {
      method: 'POST',
      headers: this.headers({
        'Content-Type': opts.contentType,
        'cache-control': `max-age=${opts.cacheSeconds ?? 3600}`,
        'x-upsert': opts.upsert ? 'true' : 'false',
      }),
      body: new Uint8Array(bytes),
    });
  }

  async copy(
    fromBucket: string,
    fromPath: string,
    toBucket: string,
    toPath: string,
    opts: PutOptions,
  ) {
    // Copiar entre buckets y fijar el cache-control propio del destino: se
    // sube de nuevo (el endpoint /copy conserva los metadatos del origen).
    const bytes = await this.download(fromBucket, fromPath);
    if (!bytes)
      throw new StorageError('El archivo a copiar no existe', false, 404);
    await this.put(toBucket, toPath, bytes, { ...opts, upsert: true });
  }

  async remove(bucket: string, paths: string[]): Promise<void> {
    if (paths.length === 0) return;
    paths.forEach(assertSafePath);
    assertSafePath(bucket);
    await this.request(`/object/${encodeURIComponent(bucket)}`, {
      method: 'DELETE',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefixes: paths }),
    });
  }

  async signedReadUrl(
    bucket: string,
    path: string,
    expiresInSeconds: number,
  ): Promise<string> {
    const response = await this.request(
      `/object/sign/${this.objectPath(bucket, path)}`,
      {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ expiresIn: expiresInSeconds }),
      },
    );
    const body = (await response!.json()) as {
      signedURL?: string;
      signedUrl?: string;
    };
    const signed = body.signedURL ?? body.signedUrl;
    if (!signed)
      throw new StorageError('Storage no devolvió la URL firmada', true);
    return `${this.base}${signed.startsWith('/') ? '' : '/'}${signed}`;
  }

  /** Firma en lote (un solo pedido para todo un listado). */
  async signedReadUrls(
    bucket: string,
    paths: string[],
    expiresInSeconds: number,
  ): Promise<string[]> {
    if (paths.length === 0) return [];
    assertSafePath(bucket);
    paths.forEach(assertSafePath);
    const response = await this.request(
      `/object/sign/${encodeURIComponent(bucket)}`,
      {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ expiresIn: expiresInSeconds, paths }),
      },
    );
    const body = (await response!.json()) as {
      path?: string;
      signedURL?: string;
      signedUrl?: string;
    }[];
    const byPath = new Map(
      body.map((r) => [r.path, r.signedURL ?? r.signedUrl]),
    );
    return paths.map((p) => {
      const signed = byPath.get(p);
      if (!signed)
        throw new StorageError('Storage no firmó todas las URLs', true);
      return `${this.base}${signed.startsWith('/') ? '' : '/'}${signed}`;
    });
  }

  publicUrl(bucket: string, path: string): string {
    return `${this.base}/object/public/${this.objectPath(bucket, path)}`;
  }
}
