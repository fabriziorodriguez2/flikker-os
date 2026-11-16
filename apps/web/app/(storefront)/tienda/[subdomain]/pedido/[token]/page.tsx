import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPublicStore, isOnStoreHost } from "@/src/storefront/data";
import { publicLinks } from "@/src/storefront/links";
import { NOINDEX } from "@/src/storefront/seo";
import { TrackingPage } from "@/src/storefront/tracking/tracking-page";

type Params = { params: Promise<{ subdomain: string; token: string }> };

export const dynamic = "force-dynamic";
// Privada: sin indexar y sin mandar la URL (que es la llave) por Referer.
export const metadata: Metadata = { ...NOINDEX, title: "Tu pedido", referrer: "no-referrer" };

/** C3.4 — Seguimiento del comprador por enlace privado. Sin cuenta. */
export default async function PublicTrackingPage({ params }: Params) {
  const { subdomain, token } = await params;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) notFound();
  const data = await getPublicStore(subdomain);
  if (!data) notFound();
  return <TrackingPage data={data} links={publicLinks(subdomain, await isOnStoreHost(subdomain))} token={token} />;
}
