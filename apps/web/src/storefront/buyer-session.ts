import { NextResponse, type NextRequest } from "next/server";
import { clientIp } from "./client-ip";
import { CLIENT_IP_HEADER, proxyKeyHeaders, storeHostFromHeaders } from "./data";
import { hostConfigFromEnv, isStoreSubdomain, resolveStoreHost } from "./host";
import { STORE_AUTH_COOKIE, STORE_AUTH_PATH, STORE_SESSION_COOKIE, STORE_SESSION_TOKEN } from "./store-cookies";

const API_URL = process.env.API_URL ?? "http://localhost:3000";
/** Lo lee la API para identificar la sesión (nunca lo manda el navegador). */
export const BUYER_SESSION_HEADER = "x-commerce-buyer-session";
/** Encabezado propio que el navegador solo puede mandar desde la misma tienda (CSRF). */
export const CSRF_HEADER = "x-flikker-csrf";
const SESSION_DAYS = 30;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" },
  });
export const notFound = () => json({ message: "No encontrado" }, 404);

/**
 * C5.2 — La sesión de comprador SOLO existe en el host de la tienda: el
 * subdominio sale del encabezado `Host` real (nunca de la URL, del cuerpo ni
 * de `X-Forwarded-Host`) y tiene que coincidir con el de la ruta. Desde el
 * panel, la vista previa u otra tienda: 404.
 */
export function storeHostMatches(req: NextRequest, subdomain: string): boolean {
  if (!isStoreSubdomain(subdomain)) return false;
  const host = resolveStoreHost(req.headers.get("host"), hostConfigFromEnv(process.env));
  return host.kind === "store" && host.subdomain === subdomain;
}

/**
 * C5.3 — Igual que `storeHostMatches`, pero para rutas de la tienda que el
 * proxy REESCRIBE (`/cuenta/*` → `/tienda/{sub}/cuenta/*`). Ahí el `Host`
 * no sirve: en producción vale solo el marcador que pone el proxy
 * (`x-flikker-storefront`, que borra si viene de afuera); en `next dev` la
 * reescritura se reenvía con `Host: localhost` y el host real en
 * `x-forwarded-host` (verificado), igual que el resto de la tienda.
 */
export function storeRouteHostMatches(req: NextRequest, subdomain: string, nodeEnv: string | undefined = process.env.NODE_ENV): boolean {
  if (!isStoreSubdomain(subdomain)) return false;
  return storeHostFromHeaders((name) => req.headers.get(name), subdomain, nodeEnv);
}

/**
 * CSRF en acciones con sesión: además de `SameSite=Lax`, exige el encabezado
 * propio (un formulario de otro sitio no puede mandarlo sin preflight) y un
 * `Origin` igual al de la tienda.
 */
export function sameOriginRequest(req: NextRequest): boolean {
  if (req.headers.get(CSRF_HEADER) !== "1") return false;
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function buyerToken(req: NextRequest): string | null {
  const value = req.cookies.get(STORE_SESSION_COOKIE)?.value;
  return value && STORE_SESSION_TOKEN.test(value) ? value : null;
}

function secureCookie(req: NextRequest) {
  return process.env.NODE_ENV === "production" || req.headers.get("x-forwarded-proto") === "https" || req.nextUrl.protocol === "https:";
}

/** Host-only (sin `Domain`), httpOnly, `SameSite=Lax`, `Secure` en HTTPS. */
export function setBuyerCookie(res: NextResponse, req: NextRequest, token: string) {
  res.cookies.set(STORE_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookie(req),
    path: "/",
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
}

export function clearBuyerCookie(res: NextResponse, req: NextRequest) {
  res.cookies.set(STORE_SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: secureCookie(req), path: "/", maxAge: 0 });
}

/**
 * C5.3 — Contexto temporal de "Continuar con Mi Flikker" (`state` +
 * `code_verifier`): host-only, httpOnly, `SameSite=Lax`, `Secure` en HTTPS,
 * solo para `/cuenta` y 10 minutos. Se borra al terminar o fallar el flujo.
 */
export function setAuthCookie(res: NextResponse, req: NextRequest, value: string, maxAge: number) {
  res.cookies.set(STORE_AUTH_COOKIE, value, { httpOnly: true, sameSite: "lax", secure: secureCookie(req), path: STORE_AUTH_PATH, maxAge });
}

export function clearAuthCookie(res: NextResponse, req: NextRequest) {
  res.cookies.set(STORE_AUTH_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: secureCookie(req), path: STORE_AUTH_PATH, maxAge: 0 });
}

/** Reenvío servidor → API pública de la tienda, con la IP del cliente y el token (si hay). */
export async function callBuyerApi(
  req: NextRequest,
  subdomain: string,
  path: string,
  init: { method: "GET" | "POST"; body?: string; token?: string | null },
) {
  const ip = clientIp((name) => req.headers.get(name));
  const key = proxyKeyHeaders();
  const res = await fetch(`${API_URL}/public/stores/${subdomain}/${path}`, {
    method: init.method,
    headers: {
      ...(init.method === "POST" ? { "Content-Type": "application/json" } : {}),
      ...key,
      ...(ip && Object.keys(key).length ? { [CLIENT_IP_HEADER]: ip } : {}),
      ...(init.token ? { [BUYER_SESSION_HEADER]: init.token } : {}),
      ...(req.headers.get("user-agent") ? { "User-Agent": req.headers.get("user-agent")! } : {}),
    },
    body: init.method === "POST" ? init.body || "{}" : undefined,
    cache: "no-store",
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, data, retryAfter: res.headers.get("retry-after") };
}

export { json as buyerJson };
