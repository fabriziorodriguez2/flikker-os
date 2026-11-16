import type { Metadata } from "next";
import { getPreviewProduct } from "@/src/storefront/data";
import { previewLinks } from "@/src/storefront/links";
import { NOINDEX } from "@/src/storefront/seo";
import PreviewBridge from "@/src/storefront/preview-bridge";
import PreviewUnavailable from "../../preview-unavailable";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { ...NOINDEX, title: "Vista previa de tu tienda" };

export default async function StorePreviewProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const result = await getPreviewProduct(slug);
  if (!result.ok) return <PreviewUnavailable failure={result} />;
  // Cliente: aplica en vivo los cambios en edición que manda Commerce → Diseño.
  return <PreviewBridge kind="product" data={result.data} links={previewLinks()} />;
}
