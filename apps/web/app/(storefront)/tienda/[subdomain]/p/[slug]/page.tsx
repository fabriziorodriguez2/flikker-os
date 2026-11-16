import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { COMMERCE_STORE_DOMAIN } from "@/src/config/commerce";
import { getPublicProduct, isOnStoreHost } from "@/src/storefront/data";
import { publicLinks } from "@/src/storefront/links";
import { NOINDEX, productJsonLd, productMetadata } from "@/src/storefront/seo";
import { getStorefrontTheme } from "@/src/storefront/themes/registry";

type Params = { params: Promise<{ subdomain: string; slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { subdomain, slug } = await params;
  const data = await getPublicProduct(subdomain, slug);
  if (!data) return { ...NOINDEX, title: "Producto no disponible" };
  return productMetadata(data, { storeDomain: COMMERCE_STORE_DOMAIN, indexable: await isOnStoreHost(subdomain) });
}

/** Detalle de producto (URL semántica: `/p/{slug}`). */
export default async function PublicProductPage({ params }: Params) {
  const { subdomain, slug } = await params;
  const data = await getPublicProduct(subdomain, slug);
  if (!data) notFound();
  const theme = getStorefrontTheme(data.design.theme.key);
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: productJsonLd(data, COMMERCE_STORE_DOMAIN) }} />
      <theme.Product data={data} links={publicLinks(subdomain, await isOnStoreHost(subdomain))} />
    </>
  );
}
