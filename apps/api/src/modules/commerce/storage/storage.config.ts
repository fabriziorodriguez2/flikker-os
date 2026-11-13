import { resolve } from 'path';
import { LocalObjectStorage } from './local-object-storage';
import { DisabledObjectStorage, type ObjectStorage } from './object-storage';
import { SupabaseObjectStorage } from './supabase-object-storage';

/**
 * Elige el almacenamiento de fotos. Reglas de seguridad:
 *  - Nunca hay un proveedor "de respaldo": si lo pedido no está bien
 *    configurado, queda DESACTIVADO (las subidas responden 503).
 *  - Supabase exige declarar el entorno del proyecto
 *    (SUPABASE_STORAGE_ENVIRONMENT) y que coincida con el de la app: un
 *    desarrollo nunca usa buckets de producción por accidente.
 *  - Sin configuración: disco local fuera de producción; en producción,
 *    desactivado.
 */
export function createObjectStorage(env: NodeJS.ProcessEnv): ObjectStorage {
  const provider = env.COMMERCE_STORAGE_PROVIDER?.trim().toLowerCase();
  const isProduction = env.NODE_ENV === 'production';
  const privateBucket =
    env.COMMERCE_STORAGE_PRIVATE_BUCKET?.trim() || 'commerce-private';
  const publicBucket =
    env.COMMERCE_STORAGE_PUBLIC_BUCKET?.trim() || 'commerce-public';

  if (provider === 'supabase') {
    const url = env.SUPABASE_URL?.trim();
    const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    const declared = env.SUPABASE_STORAGE_ENVIRONMENT?.trim().toLowerCase();
    const expected = isProduction ? 'production' : 'development';
    if (!url || !key) {
      return new DisabledObjectStorage(
        'faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY',
      );
    }
    if (declared !== expected) {
      return new DisabledObjectStorage(
        `SUPABASE_STORAGE_ENVIRONMENT debe ser "${expected}" en este entorno`,
      );
    }
    return new SupabaseObjectStorage(url, key, privateBucket, publicBucket);
  }

  if (provider === 'local' || (!provider && !isProduction)) {
    if (isProduction)
      return new DisabledObjectStorage(
        'el disco local no se usa en producción',
      );
    const secret =
      env.COMMERCE_STORAGE_LOCAL_SECRET?.trim() || env.JWT_SECRET?.trim();
    if (!secret)
      return new DisabledObjectStorage(
        'falta un secreto para firmar URLs locales',
      );
    return new LocalObjectStorage(
      resolve(env.COMMERCE_STORAGE_LOCAL_DIR?.trim() || '.storage-local'),
      secret,
      (env.API_BASE_URL?.trim() || 'http://localhost:3000').replace(/\/+$/, ''),
      privateBucket,
      publicBucket,
    );
  }

  if (provider === 'none' || !provider) {
    return new DisabledObjectStorage('no hay proveedor configurado');
  }
  return new DisabledObjectStorage(`proveedor desconocido: ${provider}`);
}
