import type { Metadata } from "next";
import { getPreviewStore } from "@/src/storefront/data";
import { previewLinks } from "@/src/storefront/links";
import { NOINDEX } from "@/src/storefront/seo";
import CheckoutPage from "@/src/storefront/checkout/checkout-page";
import PreviewUnavailable from "../preview-unavailable";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { ...NOINDEX, title: "Finalizar compra · Vista previa" };

/** Checkout de demostración del dueño (C3.2): nunca crea pedidos ni cobra. */
export default async function PreviewCheckoutPage() {
  const result = await getPreviewStore();
  if (!result.ok) return <PreviewUnavailable failure={result} />;
  return <CheckoutPage data={result.data} links={previewLinks()} />;
}
