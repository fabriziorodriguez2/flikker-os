/**
 * Subdominio de la tienda (`mitienda.<dominio>`). En C1 solo se valida y se
 * reserva; la tienda pública llega en C2.
 */

export const SUBDOMAIN_MIN = 3;
export const SUBDOMAIN_MAX = 30;

/**
 * Nombres que no puede tomar ningún comercio: infraestructura, marcas de
 * Flikker y palabras que se prestan a suplantación.
 */
export const RESERVED_SUBDOMAINS = new Set([
  'www',
  'api',
  'app',
  'admin',
  'panel',
  'dashboard',
  'mail',
  'email',
  'smtp',
  'ftp',
  'cdn',
  'static',
  'assets',
  'img',
  'media',
  'files',
  'status',
  'help',
  'ayuda',
  'soporte',
  'support',
  'docs',
  'blog',
  'login',
  'auth',
  'cuenta',
  'account',
  'pagos',
  'pago',
  'checkout',
  'billing',
  'facturacion',
  'tienda',
  'tiendas',
  'shop',
  'store',
  'demo',
  'test',
  'staging',
  'dev',
  'flikker',
  'flikkerpass',
  'pass',
  'commerce',
  'intelligence',
  'mi',
  'mi-flikker',
  'oficial',
  'seguridad',
  'security',
  'root',
  'null',
  'undefined',
]);

export type SubdomainProblem = 'FORMAT' | 'LENGTH' | 'RESERVED';

export const SUBDOMAIN_PROBLEM_MESSAGES: Record<SubdomainProblem, string> = {
  LENGTH: `Tiene que tener entre ${SUBDOMAIN_MIN} y ${SUBDOMAIN_MAX} caracteres.`,
  FORMAT:
    'Usá solo letras minúsculas, números y guiones (sin tildes, espacios ni guiones al principio o al final).',
  RESERVED: 'Ese nombre está reservado. Probá con otro.',
};

/** Minúsculas y sin espacios alrededor. No inventa ni corrige el nombre. */
export function normalizeSubdomain(raw: string): string {
  return raw.trim().toLowerCase();
}

export function subdomainProblem(name: string): SubdomainProblem | null {
  if (name.length < SUBDOMAIN_MIN || name.length > SUBDOMAIN_MAX)
    return 'LENGTH';
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(name) || name.includes('--')) {
    return 'FORMAT';
  }
  if (RESERVED_SUBDOMAINS.has(name)) return 'RESERVED';
  return null;
}

/**
 * Sugerencia a partir del nombre del negocio ("Bar Fraternidad" →
 * "barfraternidad"). Solo una propuesta: el dueño la puede cambiar y la
 * disponibilidad la confirma la base.
 */
export function suggestSubdomain(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, SUBDOMAIN_MAX);
  return base.length >= SUBDOMAIN_MIN ? base : '';
}
