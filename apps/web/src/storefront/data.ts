import { cache } from "react";
import { headers } from "next/headers";
import { getEffectiveApiContext, getSession } from "@/lib/auth";
import type { StorefrontData, StorefrontProductData } from "./contract";
import { hostConfigFromEnv, isStoreSubdomain, resolveStoreHost } from "./host";

/**
 * Datos de la tienda, SOLO en el servidor. Los temas no llaman a la API: la
 * página trae los datos acá y se los pasa al tema por el contrato.
 */

const API_URL = process.env.API_URL ?? "http://localhost:3000";

/** Lo pone el proxy al reescribir un host de tiendas (y lo borra en cualquier otro). */
export const STORE_HOST_HEADER = "x-flikker-storefront";
export const PROXY_KEY_HEADER = "x-flikker-storefront-key";
export const CLIENT_IP_HEADER = "x-flikker-client-ip";

/** Clave compartida con la API (rate limit por visitante). Sin clave: comportamiento normal. */
export function proxyKeyHeaders(): Record<string, string> {
  const key = process.env.STOREFRONT_PROXY_KEY?.trim();
  return key ? { [PROXY_KEY_HEADER]: key } : {};
}

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;

/**
 * Sin caché de datos de Next, a propósito. Con revalidación por tiempo, una
 * tienda despublicada (o un producto pausado) se seguía mostrando hasta
 * revalidar: se verificó en local. Cuando exista la publicación (C3), cada
 * cambio de estado o de catálogo tiene que llamar a `revalidateTag(tag)` y
 * recién ahí se puede volver a cachear. La etiqueta ya queda puesta.
 */
async function publicGet<T>(path: string, tag: string): Promise<T | null> {
  const res = await fetch(`${API_URL}${path}`, {
    headers: proxyKeyHeaders(),
    cache: "no-store",
    next: { tags: [tag] },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Tienda no disponible (${res.status})`);
  return (await res.json()) as T;
}

export const getPublicStore = cache(async (subdomain: string): Promise<StorefrontData | null> => {
  if (!isStoreSubdomain(subdomain)) return null;
  return publicGet<StorefrontData>(`/public/stores/${subdomain}`, `storefront:${subdomain}`);
});

export const getPublicProduct = cache(
  async (subdomain: string, slug: string): Promise<StorefrontProductData | null> => {
    if (!isStoreSubdomain(subdomain) || !SLUG.test(slug)) return null;
    return publicGet<StorefrontProductData>(
      `/public/stores/${subdomain}/products/${slug}`,
      `storefront:${subdomain}`,
    );
  },
);

/** ¿Esta request llegó por el host propio de la tienda (`{sub}.flikker.uy`)? */
export async function isOnStoreHost(subdomain: string): Promise<boolean> {
  const h = await headers();
  return storeHostFromHeaders((name) => h.get(name), subdomain, process.env.NODE_ENV);
}

/**
 * Marcador del proxy (lo único que vale en producción). Solo en desarrollo,
 * `next dev` trata `{sub}.localhost` como otro origen y reenvía el pedido por
 * HTTP, perdiendo el marcador: ahí se acepta el `x-forwarded-host` que pone
 * el propio Next. Solo cambia cómo se arman los links, nunca el tenant (que
 * sale de la ruta y lo valida la API).
 */
export function storeHostFromHeaders(
  get: (name: string) => string | null,
  subdomain: string,
  nodeEnv: string | undefined,
): boolean {
  if (get(STORE_HOST_HEADER) === subdomain) return true;
  if (nodeEnv === "production") return false;
  const devConfig = { ...hostConfigFromEnv(process.env), allowLocalhost: true };
  const forwarded = resolveStoreHost(get("x-forwarded-host"), devConfig);
  const direct = resolveStoreHost(get("host"), devConfig);
  return direct.kind === "none" && forwarded.kind === "store" && forwarded.subdomain === subdomain;
}

export type PreviewResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: "unauthenticated" | "forbidden" | "disabled" | "not-found" | "error"; message?: string };

async function previewGet<T>(path: string): Promise<PreviewResult<T>> {
  const session = await getSession();
  if (!session) return { ok: false, reason: "unauthenticated" };
  const { accessToken, businessId } = getEffectiveApiContext(session);
  const res = await fetch(`${API_URL}/commerce/storefront/preview${path}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(businessId ? { "x-business-id": businessId } : {}),
    },
    cache: "no-store",
  });
  if (res.ok) return { ok: true, data: (await res.json()) as T };
  const body = (await res.json().catch(() => null)) as { message?: string } | null;
  const message = typeof body?.message === "string" ? body.message : undefined;
  if (res.status === 401) return { ok: false, reason: "unauthenticated" };
  if (res.status === 403) return { ok: false, reason: "forbidden", message };
  if (res.status === 409) return { ok: false, reason: "disabled", message };
  if (res.status === 404) return { ok: false, reason: "not-found", message };
  return { ok: false, reason: "error", message };
}

export const getPreviewStore = cache(() => previewGet<StorefrontData>(""));

export const getPreviewProduct = cache((slug: string) =>
  SLUG.test(slug)
    ? previewGet<StorefrontProductData>(`/products/${slug}`)
    : Promise.resolve<PreviewResult<StorefrontProductData>>({ ok: false, reason: "not-found" }),
);
