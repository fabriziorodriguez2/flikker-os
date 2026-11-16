import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPreviewStore } from "@/src/storefront/data";
import { previewLinks } from "@/src/storefront/links";
import { NOINDEX } from "@/src/storefront/seo";
import { TrackingPage } from "@/src/storefront/tracking/tracking-page";
import PreviewUnavailable from "../../preview-unavailable";

type Params = { params: Promise<{ token: string }> };

export const dynamic = "force-dynamic";
export const metadata: Metadata = { ...NOINDEX, title: "Seguimiento · Vista previa", referrer: "no-referrer" };

/** C3.4 — Seguimiento de un pedido de prueba, tal como lo vería el comprador. */
export default async function PreviewTrackingPage({ params }: Params) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) notFound();
  const result = await getPreviewStore();
  if (!result.ok) return <PreviewUnavailable failure={result} />;
  return <TrackingPage data={result.data} links={previewLinks()} token={token} />;
}
