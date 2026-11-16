import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPublicStore, isOnStoreHost } from "@/src/storefront/data";
import { publicLinks } from "@/src/storefront/links";
import { NOINDEX } from "@/src/storefront/seo";
import CheckoutPage from "@/src/storefront/checkout/checkout-page";

type Params = { params: Promise<{ subdomain: string }> };

export const dynamic = "force-dynamic";
export const metadata: Metadata = { ...NOINDEX, title: "Finalizar compra" };

/**
 * Checkout de una tienda pública. Mientras el carrito público esté apagado
 * (`ordering.cart = "off"`), no existe: 404 igual que una tienda inexistente.
 */
export default async function PublicCheckoutPage({ params }: Params) {
  const { subdomain } = await params;
  const data = await getPublicStore(subdomain);
  if (!data || data.ordering.cart === "off") notFound();
  return <CheckoutPage data={data} links={publicLinks(subdomain, await isOnStoreHost(subdomain))} />;
}
