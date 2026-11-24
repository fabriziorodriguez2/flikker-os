import { NotFoundException } from '@nestjs/common';
import { BusinessStatus, CommerceStatus } from '@prisma/client';
import { commerceStoreDomain } from './commerce.service';
import { subdomainProblem } from './subdomain';

/**
 * Origen público de una tienda, SIEMPRE derivado en el servidor (subdominio
 * registrado + dominio configurado), nunca de algo que mande el navegador.
 * `COMMERCE_STORE_DEV_ORIGIN_PORT` arma `http://{sub}.localhost:{port}` y solo
 * vale fuera de producción.
 */
export function storeOrigin(
  subdomain: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (subdomainProblem(subdomain)) throw new NotFoundException();
  const port = env.COMMERCE_STORE_DEV_ORIGIN_PORT?.trim();
  if (env.NODE_ENV !== 'production' && port && /^\d{2,5}$/.test(port)) {
    return `http://${subdomain}.localhost:${port}`;
  }
  return `https://${subdomain}.${commerceStoreDomain()}`;
}

/** Negocios que no operan: se ve su historial, pero nunca se enlaza su tienda. */
export const BUSINESS_OFFLINE: BusinessStatus[] = [
  BusinessStatus.INACTIVE,
  BusinessStatus.SUSPENDED,
  BusinessStatus.ARCHIVED,
];

/** Enlace a la tienda solo si HOY está publicada y el negocio opera. */
export function publishedStoreUrl(
  store: {
    subdomain: string | null;
    status: CommerceStatus;
    business: { isActive: boolean; status: BusinessStatus };
  } | null,
): string | null {
  if (
    !store?.subdomain ||
    store.status !== CommerceStatus.ACTIVE ||
    !store.business.isActive ||
    BUSINESS_OFFLINE.includes(store.business.status) ||
    subdomainProblem(store.subdomain)
  ) {
    return null;
  }
  return storeOrigin(store.subdomain);
}
