/**
 * Límites y costos configurables por entorno (valores por defecto pensados
 * para Supabase Free: 1 GB de almacenamiento, 5 GB de egress).
 */
function int(value: string | undefined, fallback: number, min = 0): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= min ? n : fallback;
}

export interface MediaLimits {
  /** Tamaño máximo de un archivo subido. */
  maxUploadBytes: number;
  /** Fotos vivas (no rechazadas ni purgadas) por negocio. */
  maxMediaPerBusiness: number;
  /** Bytes guardados (todas las versiones) por negocio. */
  maxStoredBytesPerBusiness: number;
  /** Subidas sin terminar al mismo tiempo por negocio. */
  maxPendingUploadsPerBusiness: number;
  /** Vencimiento del permiso de subida (lo aplica Flikker). */
  uploadTtlSeconds: number;
  /** Vida de las URLs firmadas de lectura (vista previa, panel). */
  signedReadTtlSeconds: number;
  /** Caché de las fotos públicas. Las URLs cambian al reemplazar. */
  publicCacheSeconds: number;
  /** Fotos procesadas que nadie asoció: se descartan después de esto. */
  unattachedTtlHours: number;
  /** Fotos borradas: los archivos privados se conservan este tiempo. */
  purgeGraceDays: number;
  /** Reintentos de procesamiento ante errores del proveedor. */
  maxProcessingAttempts: number;
}

export function mediaLimitsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): MediaLimits {
  return {
    maxUploadBytes: int(
      env.COMMERCE_MEDIA_MAX_UPLOAD_BYTES,
      10 * 1024 * 1024,
      1,
    ),
    maxMediaPerBusiness: int(env.COMMERCE_MEDIA_MAX_PER_BUSINESS, 500, 1),
    maxStoredBytesPerBusiness: int(
      env.COMMERCE_MEDIA_MAX_STORED_BYTES_PER_BUSINESS,
      150 * 1024 * 1024,
      1,
    ),
    maxPendingUploadsPerBusiness: int(
      env.COMMERCE_MEDIA_MAX_PENDING_PER_BUSINESS,
      20,
      1,
    ),
    uploadTtlSeconds: int(env.COMMERCE_MEDIA_UPLOAD_TTL_SECONDS, 600, 30),
    signedReadTtlSeconds: int(
      env.COMMERCE_MEDIA_SIGNED_READ_TTL_SECONDS,
      600,
      30,
    ),
    publicCacheSeconds: int(
      env.COMMERCE_MEDIA_PUBLIC_CACHE_SECONDS,
      31_536_000,
      0,
    ),
    unattachedTtlHours: int(env.COMMERCE_MEDIA_UNATTACHED_TTL_HOURS, 24, 1),
    purgeGraceDays: int(env.COMMERCE_MEDIA_PURGE_GRACE_DAYS, 30, 0),
    maxProcessingAttempts: int(
      env.COMMERCE_MEDIA_MAX_PROCESSING_ATTEMPTS,
      3,
      1,
    ),
  };
}

export const MEDIA_LIMITS = Symbol('COMMERCE_MEDIA_LIMITS');
