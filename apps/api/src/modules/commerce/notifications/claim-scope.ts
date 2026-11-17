import { Prisma } from '@prisma/client';

/**
 * Filtro opcional por negocio. El worker NO lo usa (procesa todo); sirve
 * para acciones puntuales de administración y para que suites de tests que
 * comparten base no se roben eventos entre sí.
 */
export function scopeSql(businessIds?: string[]) {
  return businessIds
    ? Prisma.sql`AND business_id = ANY(${businessIds}::text[])`
    : Prisma.empty;
}
