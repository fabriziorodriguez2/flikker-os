import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { hostConfigFromEnv, isStoreSubdomain } from "./host";
import { STORE_AUTH_VALUE } from "./store-cookies";

/**
 * C5.3 — "Continuar con Mi Flikker": piezas puras compartidas por los route
 * handlers de la tienda (`/cuenta/conectar`, `/cuenta/vuelta`) y del host
 * central (`/api/mi-flikker/conectar`). Solo servidor.
 */

const B64URL_43 = /^[A-Za-z0-9_-]{43}$/;
export const AUTH_COOKIE_MAX_AGE = 10 * 60;

export type ReturnTarget = "c" | "h";
/** A dónde vuelve la persona en la tienda: nunca una URL que mande el navegador. */
export const returnPath = (ret: ReturnTarget) => (ret === "c" ? "/checkout" : "/");
export const returnTargetFrom = (raw: string | null): ReturnTarget => (raw === "checkout" ? "c" : "h");

export const isB64Url43 = (value: unknown): value is string => typeof value === "string" && B64URL_43.test(value);

export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

/** `state` y `code_verifier` nuevos (32 bytes cada uno) y el valor de `flk_store_auth`. */
export function newAuthContext(ret: ReturnTarget) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  return { state, verifier, challenge: pkceChallenge(verifier), cookieValue: `${state}.${verifier}.${ret}` };
}

export function parseAuthCookie(value: string | undefined | null) {
  if (!value || !STORE_AUTH_VALUE.test(value)) return null;
  const [state, verifier, ret] = value.split(".");
  return { state, verifier, ret: ret as ReturnTarget };
}

export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

type Env = { NODE_ENV?: string; MI_FLIKKER_ORIGIN?: string; NEXT_PUBLIC_COMMERCE_STORE_DOMAIN?: string; STOREFRONT_ALLOW_LOCALHOST?: string };

const isLocal = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1";

/**
 * Origen del host central de Mi Flikker (configuración del servidor, nunca
 * del navegador). https en producción; http solo para localhost en desarrollo.
 * Sin configurar: el flujo no existe (el botón no se muestra).
 */
export function centralOrigin(env: Env = process.env): string | null {
  const raw = env.MI_FLIKKER_ORIGIN?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) return null;
  const devLocal = env.NODE_ENV !== "production" && url.protocol === "http:" && isLocal(url.hostname);
  if (url.protocol !== "https:" && !devLocal) return null;
  return url.origin;
}

/**
 * Defensa en profundidad en el host central: la vuelta que derivó la API
 * tiene que ser EXACTAMENTE `/cuenta/vuelta` en el host de la tienda pedida
 * (`{sub}.{dominio}` por https; `{sub}.localhost` solo en desarrollo). Nada
 * de dominios externos, subdominios reservados ni otra tienda.
 */
export function isAllowedStoreReturn(uri: unknown, subdomain: string, env: Env = process.env): uri is string {
  return isStoreUrl(uri, subdomain, /^\/cuenta\/vuelta$/, env);
}

/** C5.5 — El seguimiento de un pedido: solo `/pedido/{token}` en el host de ESA tienda. */
export function isAllowedTrackingUrl(uri: unknown, subdomain: string, env: Env = process.env): uri is string {
  return isStoreUrl(uri, subdomain, /^\/pedido\/[A-Za-z0-9_-]{43}$/, env);
}

function isStoreUrl(uri: unknown, subdomain: string, path: RegExp, env: Env): uri is string {
  if (typeof uri !== "string" || !isStoreSubdomain(subdomain)) return false;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.username || url.password || url.search || url.hash || !path.test(url.pathname)) return false;
  const config = hostConfigFromEnv(env);
  if (url.protocol === "https:" && url.hostname === `${subdomain}.${config.storeDomain.toLowerCase()}` && !url.port) return true;
  return env.NODE_ENV !== "production" && config.allowLocalhost && url.hostname === `${subdomain}.localhost` && /^https?:$/.test(url.protocol);
}

/** Vuelta con el resultado (solo el servidor la arma; `code` solo en el Location del 303). */
export function storeCallbackUrl(redirectUri: string, params: Record<string, string>): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}
