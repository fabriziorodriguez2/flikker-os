import type { Metadata } from "next";
import { getPreviewStore } from "@/src/storefront/data";
import { previewLinks } from "@/src/storefront/links";
import { NOINDEX } from "@/src/storefront/seo";
import PreviewBridge from "@/src/storefront/preview-bridge";
import PreviewUnavailable from "./preview-unavailable";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { ...NOINDEX, title: "Vista previa de tu tienda" };

/**
 * Vista previa privada: la tienda del negocio activo de la sesión del panel
 * (mismo dominio, misma cookie), tal como la vería el público. Nunca se
 * indexa, nunca publica y no deja comprar.
 */
export default async function StorePreviewPage() {
  const result = await getPreviewStore();
  if (!result.ok) return <PreviewUnavailable failure={result} />;
  // Cliente: aplica en vivo los cambios en edición que manda Commerce → Diseño.
  return <PreviewBridge kind="home" data={result.data} links={previewLinks()} />;
}
