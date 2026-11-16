import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { COMMERCE_STORE_DOMAIN } from "@/src/config/commerce";
import { getPublicStore, isOnStoreHost } from "@/src/storefront/data";
import { publicLinks } from "@/src/storefront/links";
import { NOINDEX, storeMetadata } from "@/src/storefront/seo";
import { getStorefrontTheme } from "@/src/storefront/themes/registry";

type Params = { params: Promise<{ subdomain: string }> };

/**
 * Tienda pública. Llega por `{sub}.flikker.uy` (el proxy reescribe acá) o por
 * esta ruta directa, útil en desarrollo sin DNS. Si la tienda no existe o no
 * está publicada, la API devuelve 404 y acá también: sin contenido privado.
 */
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { subdomain } = await params;
  const data = await getPublicStore(subdomain);
  if (!data) return { ...NOINDEX, title: "Tienda no disponible" };
  return storeMetadata(data, { storeDomain: COMMERCE_STORE_DOMAIN, indexable: await isOnStoreHost(subdomain) });
}

export default async function PublicStorePage({ params }: Params) {
  const { subdomain } = await params;
  const data = await getPublicStore(subdomain);
  if (!data) notFound();
  const theme = getStorefrontTheme(data.design.theme.key);
  return <theme.Home data={data} links={publicLinks(subdomain, await isOnStoreHost(subdomain))} />;
}
