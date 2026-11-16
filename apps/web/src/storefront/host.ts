/**
 * C2.4 — Resolución de la tienda a partir del hostname.
 *
 * Reglas (todas puras y testeadas):
 *  - Solo se mira el encabezado `Host` de la conexión. Nunca
 *    `X-Forwarded-Host` ni ningún otro encabezado que el cliente pueda
 *    escribir para hacerse pasar por otra tienda.
 *  - `{sub}.flikker.uy` con UNA sola etiqueta y formato válido → tienda.
 *    `flikker.uy` y `www.flikker.uy` siguen siendo el sitio institucional.
 *  - Reservados (`api`, `admin`, `checkout`, …) y formatos inválidos
 *    (`a.b.flikker.uy`, guiones dobles, mayúsculas raras) → nunca rutean.
 *  - En desarrollo, `{sub}.localhost` también funciona (sin DNS wildcard).
 *  - El resultado es solo un candidato: la API decide si la tienda existe y
 *    está publicada. Dominios propios: se sumarían como otro `kind`, con su
 *    propia tabla de dominios verificados (no implementado todavía).
 */

/** Copia exacta de `apps/api/src/modules/commerce/subdomain.ts` (un test lo verifica). */
export const RESERVED_SUBDOMAINS = new Set([
  "www",
  "api",
  "app",
  "admin",
  "panel",
  "dashboard",
  "mail",
  "email",
  "smtp",
  "ftp",
  "cdn",
  "static",
  "assets",
  "img",
  "media",
  "files",
  "status",
  "help",
  "ayuda",
  "soporte",
  "support",
  "docs",
  "blog",
  "login",
  "auth",
  "cuenta",
  "account",
  "pagos",
  "pago",
  "checkout",
  "billing",
  "facturacion",
  "tienda",
  "tiendas",
  "shop",
  "store",
  "demo",
  "test",
  "staging",
  "dev",
  "flikker",
  "flikkerpass",
  "pass",
  "commerce",
  "intelligence",
  "mi",
  "mi-flikker",
  "oficial",
  "seguridad",
  "security",
  "root",
  "null",
  "undefined",
]);

export const SUBDOMAIN_MIN = 3;
export const SUBDOMAIN_MAX = 30;

const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** Formato y largo válidos y no reservado (mismas reglas que la API). */
export function isStoreSubdomain(value: string): boolean {
  if (value.length < SUBDOMAIN_MIN || value.length > SUBDOMAIN_MAX) return false;
  if (!LABEL.test(value) || value.includes("--")) return false;
  return !RESERVED_SUBDOMAINS.has(value);
}

export type HostResolution =
  /** No es un host de tiendas: panel, sitio, API. */
  | { kind: "none" }
  /** Host de tiendas con un subdominio candidato. */
  | { kind: "store"; subdomain: string }
  /** Host de tiendas con un subdominio que nunca puede ser una tienda. */
  | { kind: "invalid" };

export interface HostConfig {
  /** `flikker.uy`. */
  storeDomain: string;
  /** Acepta `{sub}.localhost` (solo desarrollo). */
  allowLocalhost: boolean;
}

/** `Host` → hostname en minúsculas, sin puerto. Null si no es un hostname razonable. */
export function normalizeHost(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const host = raw.trim().toLowerCase();
  if (host.length > 253) return null;
  // IPv6 literal u hosts con caracteres raros: no son tiendas.
  const match = host.match(/^([a-z0-9.-]+)(?::\d{1,5})?$/);
  if (!match) return null;
  return match[1].replace(/\.$/, "");
}

export function resolveStoreHost(
  rawHost: string | null | undefined,
  config: HostConfig,
): HostResolution {
  const host = normalizeHost(rawHost);
  if (!host) return { kind: "none" };
  const domain = config.storeDomain.toLowerCase().replace(/^\.+|\.+$/g, "");
  const suffixes = [domain, ...(config.allowLocalhost ? ["localhost"] : [])];
  for (const suffix of suffixes) {
    if (host === suffix || host === `www.${suffix}`) return { kind: "none" };
    if (!host.endsWith(`.${suffix}`)) continue;
    const label = host.slice(0, -(suffix.length + 1));
    // Una sola etiqueta: `a.b.flikker.uy` no es una tienda.
    if (label.includes(".")) return { kind: "invalid" };
    return isStoreSubdomain(label)
      ? { kind: "store", subdomain: label }
      : { kind: "invalid" };
  }
  return { kind: "none" };
}

export function hostConfigFromEnv(env: {
  NEXT_PUBLIC_COMMERCE_STORE_DOMAIN?: string;
  NODE_ENV?: string;
  STOREFRONT_ALLOW_LOCALHOST?: string;
}): HostConfig {
  return {
    storeDomain: env.NEXT_PUBLIC_COMMERCE_STORE_DOMAIN?.trim() || "flikker.uy",
    allowLocalhost:
      env.STOREFRONT_ALLOW_LOCALHOST === "1" ||
      (env.NODE_ENV !== "production" && env.STOREFRONT_ALLOW_LOCALHOST !== "0"),
  };
}

/** Rutas que, en un host de tiendas, se sirven tal cual (no son de la tienda). */
export function isPassthroughPath(pathname: string): boolean {
  if (pathname.startsWith("/api/storefront/")) return true;
  // Archivos estáticos de /public en la raíz (wordmark, íconos). robots.txt y
  // sitemap.xml NO: son propios de cada tienda.
  if (pathname === "/robots.txt" || pathname === "/sitemap.xml") return false;
  return /^\/[A-Za-z0-9._-]+\.(?:svg|png|ico|webp|jpg|jpeg|woff2?)$/.test(pathname);
}

/** Ruta interna a la que se reescribe un pedido a una tienda. */
export function storeRewritePath(subdomain: string, pathname: string): string {
  const rest = pathname === "/" ? "" : pathname;
  return `/tienda/${subdomain}${rest}`;
}
