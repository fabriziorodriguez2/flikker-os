import type { Metadata } from "next";
import type { StorefrontData, StorefrontProductData, StoreImage } from "./contract";
import { canonicalUrl } from "./links";

/**
 * Metadatos por tienda y producto. Solo se indexa una tienda publicada y
 * servida desde su propio host: la ruta de desarrollo `/tienda/{sub}` y la
 * vista previa son siempre `noindex` (con canónica al subdominio).
 */

const largest = (img: StoreImage | null | undefined) =>
  img?.sizes.length ? [...img.sizes].sort((a, b) => b.width - a.width)[0] : null;

const isAbsolute = (url: string | null | undefined): url is string => Boolean(url && /^https?:\/\//.test(url));

export function storeMetadata(
  data: StorefrontData,
  opts: { storeDomain: string; indexable: boolean },
): Metadata {
  const { store } = data;
  const sub = store.subdomain;
  const description = store.description ?? `Tienda online de ${store.name}.`;
  const url = sub ? canonicalUrl(sub, opts.storeDomain) : undefined;
  const ogImage = data.products.map((p) => largest(p.image)).find((s) => isAbsolute(s?.url));
  return {
    title: { absolute: store.name },
    description,
    alternates: url ? { canonical: url } : undefined,
    robots: opts.indexable ? { index: true, follow: true } : { index: false, follow: false },
    openGraph: {
      type: "website",
      title: store.name,
      description,
      url,
      siteName: store.name,
      locale: "es_UY",
      images: ogImage ? [{ url: ogImage.url, width: ogImage.width, height: ogImage.height }] : undefined,
    },
  };
}

export function productMetadata(
  data: StorefrontProductData,
  opts: { storeDomain: string; indexable: boolean },
): Metadata {
  const { store, product } = data;
  const sub = store.subdomain;
  const description = product.description?.slice(0, 160) ?? `${product.name} en ${store.name}.`;
  const url = sub ? canonicalUrl(sub, opts.storeDomain, `/p/${product.slug}`) : undefined;
  const image = largest(product.images[0]);
  return {
    title: { absolute: `${product.name} · ${store.name}` },
    description,
    alternates: url ? { canonical: url } : undefined,
    robots: opts.indexable ? { index: true, follow: true } : { index: false, follow: false },
    openGraph: {
      type: "website",
      title: product.name,
      description,
      url,
      siteName: store.name,
      locale: "es_UY",
      images: isAbsolute(image?.url) ? [{ url: image!.url, width: image!.width, height: image!.height }] : undefined,
    },
  };
}

/** Datos estructurados (schema.org/Product) para una tienda publicada. */
export function productJsonLd(data: StorefrontProductData, storeDomain: string): string {
  const { store, product } = data;
  const url = store.subdomain ? canonicalUrl(store.subdomain, storeDomain, `/p/${product.slug}`) : undefined;
  const images = product.images.map((i) => largest(i)?.url).filter(isAbsolute);
  // Mientras no se puede comprar online (hasta C3), no se declara disponibilidad
  // de compra: sería prometer algo que la tienda todavía no ofrece.
  const canOrder = data.ordering.enabled;
  const availability = canOrder
    ? product.available
      ? "https://schema.org/InStock"
      : "https://schema.org/OutOfStock"
    : undefined;
  const offers = product.priceTo
    ? {
        "@type": "AggregateOffer",
        priceCurrency: product.currency,
        lowPrice: product.price,
        highPrice: product.priceTo,
        availability,
      }
    : { "@type": "Offer", priceCurrency: product.currency, price: product.price, availability, url: canOrder ? url : undefined };
  const json = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: product.description ?? undefined,
    image: images.length ? images : undefined,
    brand: { "@type": "Brand", name: store.name },
    offers,
  };
  // Nada de "</script>" dentro del JSON.
  return JSON.stringify(json).replace(/</g, "\\u003c");
}

export const NOINDEX: Metadata = { robots: { index: false, follow: false, nocache: true } };
