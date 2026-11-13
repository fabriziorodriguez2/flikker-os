/**
 * Almacenamiento de objetos para Commerce, detrás de una interfaz propia.
 * Hoy: Supabase Storage (o disco local en desarrollo y tests). Migrar a R2 u
 * otro proveedor = otra implementación de esta interfaz; Commerce no cambia.
 *
 * Reglas que valen para todas las implementaciones:
 *  - Las rutas las arma SIEMPRE el backend (nunca vienen del cliente).
 *  - Las credenciales privilegiadas viven solo en el backend.
 *  - El bucket privado nunca es accesible sin una URL firmada de lectura.
 */

export interface SignedUpload {
  /** A dónde sube el navegador (PUT con el archivo como cuerpo). */
  url: string;
  method: 'PUT';
  /** Encabezados que el navegador tiene que mandar. */
  headers: Record<string, string>;
  /** Vence el permiso del lado de Flikker (el backend no acepta después). */
  expiresAt: Date;
}

export interface PutOptions {
  contentType: string;
  /** Segundos de caché para lecturas públicas. */
  cacheSeconds?: number;
  upsert?: boolean;
}

export interface ObjectStorage {
  readonly name: 'supabase' | 'local' | 'disabled';
  readonly privateBucket: string;
  readonly publicBucket: string;
  /**
   * Cuánto vale de verdad una URL firmada de subida EN EL PROVEEDOR, aunque
   * Flikker la dé por vencida antes (Supabase: 2 h, no configurable ni
   * revocable). Durante esa ventana, la limpieza vuelve a borrar la
   * cuarentena de subidas rechazadas por si llega un archivo tardío.
   */
  readonly signedUploadValiditySeconds: number | null;

  createSignedUpload(
    bucket: string,
    path: string,
    opts: { contentType: string; maxBytes: number; expiresInSeconds: number },
  ): Promise<SignedUpload>;
  /** Descarga completa (para validar y procesar). `null` si no existe. */
  download(bucket: string, path: string): Promise<Buffer | null>;
  put(
    bucket: string,
    path: string,
    bytes: Buffer,
    opts: PutOptions,
  ): Promise<void>;
  copy(
    fromBucket: string,
    fromPath: string,
    toBucket: string,
    toPath: string,
    opts: PutOptions,
  ): Promise<void>;
  /** Idempotente: borrar lo que no existe no es error. */
  remove(bucket: string, paths: string[]): Promise<void>;
  signedReadUrl(
    bucket: string,
    path: string,
    expiresInSeconds: number,
  ): Promise<string>;
  /** Varias URLs firmadas de una vez (listados): en el mismo orden. */
  signedReadUrls(
    bucket: string,
    paths: string[],
    expiresInSeconds: number,
  ): Promise<string[]>;
  publicUrl(bucket: string, path: string): string;
}

/** Error del proveedor. `retryable` = vale la pena reintentar (red, 5xx). */
export class StorageError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'StorageError';
  }
}

/**
 * Sin proveedor configurado: todo responde con un error claro. Nunca se usa
 * otro proveedor "por las dudas" (en especial, nunca producción).
 */
export class DisabledObjectStorage implements ObjectStorage {
  readonly name = 'disabled' as const;
  readonly signedUploadValiditySeconds: number | null = null;
  readonly privateBucket = '';
  readonly publicBucket = '';
  constructor(readonly reason: string) {}
  private error(): StorageError {
    return new StorageError(
      `Almacenamiento de fotos no disponible: ${this.reason}`,
      false,
      503,
    );
  }
  createSignedUpload(): Promise<SignedUpload> {
    return Promise.reject(this.error());
  }
  download(): Promise<Buffer | null> {
    return Promise.reject(this.error());
  }
  put(): Promise<void> {
    return Promise.reject(this.error());
  }
  copy(): Promise<void> {
    return Promise.reject(this.error());
  }
  remove(): Promise<void> {
    return Promise.reject(this.error());
  }
  signedReadUrl(): Promise<string> {
    return Promise.reject(this.error());
  }
  signedReadUrls(): Promise<string[]> {
    return Promise.reject(this.error());
  }
  publicUrl(): string {
    throw this.error();
  }
}

export const OBJECT_STORAGE = Symbol('COMMERCE_OBJECT_STORAGE');

/** Rutas: siempre armadas acá, con ids que genera el backend. */
export const mediaPaths = {
  quarantine: (businessId: string, mediaId: string) =>
    `quarantine/${businessId}/${mediaId}/upload`,
  rendition: (
    businessId: string,
    storeId: string,
    mediaId: string,
    rendition: string,
  ) => `media/${businessId}/${storeId}/${mediaId}/${rendition}.webp`,
};

/** Solo letras, números, guiones y barras; sin "..", sin barras iniciales. */
export function assertSafePath(path: string): void {
  if (
    !path ||
    path.startsWith('/') ||
    path.includes('..') ||
    path.includes('\\') ||
    !/^[A-Za-z0-9/_.-]+$/.test(path)
  ) {
    throw new StorageError('Ruta de almacenamiento inválida', false, 400);
  }
}
