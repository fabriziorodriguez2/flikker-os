import type { Metadata } from "next";
import { getPreviewStore } from "@/src/storefront/data";
import { previewLinks } from "@/src/storefront/links";
import { NOINDEX } from "@/src/storefront/seo";
import { WithdrawalPage } from "@/src/storefront/tracking/tracking-page";
import PreviewUnavailable from "../preview-unavailable";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { ...NOINDEX, title: "Botón de arrepentimiento · Vista previa" };

/** C3.4 — Botón de arrepentimiento en la vista previa (con pedidos de prueba). */
export default async function PreviewWithdrawalPage() {
  const result = await getPreviewStore();
  if (!result.ok) return <PreviewUnavailable failure={result} />;
  return <WithdrawalPage data={result.data} links={previewLinks()} />;
}
