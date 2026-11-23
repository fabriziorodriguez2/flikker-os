import type { StorefrontLinks } from "./contract";

/**
 * Links de una tienda pública.
 *  - En su propio host (`{sub}.flikker.uy`): rutas desde la raíz.
 *  - En la ruta de desarrollo del panel (`/tienda/{sub}`): con ese prefijo.
 * La cotización y las imágenes de marca pasan por la web (`/api/storefront`),
 * nunca directo a la API.
 */
export function publicLinks(subdomain: string, onStoreHost: boolean): StorefrontLinks {
  const base = onStoreHost ? "" : `/tienda/${subdomain}`;
  return {
    home: base || "/",
    productBase: `${base}/p`,
    quoteTemplate: `/api/storefront/${subdomain}/products/{slug}/quote`,
    brandBase: `/api/storefront/${subdomain}/brand`,
    cartQuote: `/api/storefront/${subdomain}/cart/quote`,
    checkout: `${base}/checkout`,
    checkoutQuote: `/api/storefront/${subdomain}/checkout/quote`,
    checkoutAddress: `/api/storefront/${subdomain}/checkout/address`,
    checkoutPlace: `/api/storefront/${subdomain}/checkout/place`,
    ordersPanel: null,
    trackTemplate: `${base}/pedido/{token}`,
    trackApiTemplate: `/api/storefront/${subdomain}/orders/{token}`,
    withdrawal: `${base}/arrepentimiento`,
    withdrawalApi: `/api/storefront/${subdomain}/withdrawal`,
    recoverApi: `/api/storefront/${subdomain}/orders/recover`,
    // C5.2 — Ingreso del comprador: solo en el host propio de la tienda (la
    // cookie de sesión es host-only). En la ruta de desarrollo no existe.
    buyerApi: onStoreHost ? `/api/storefront/${subdomain}/buyer` : null,
  };
}

/** Vista previa del dueño: dentro del panel, con su sesión. */
export function previewLinks(): StorefrontLinks {
  return {
    home: "/vista-previa-tienda",
    productBase: "/vista-previa-tienda/p",
    quoteTemplate: "/api/proxy/commerce/storefront/preview/products/{slug}/quote",
    brandBase: null,
    cartQuote: "/api/proxy/commerce/storefront/preview/cart/quote",
    checkout: "/vista-previa-tienda/checkout",
    checkoutQuote: "/api/proxy/commerce/storefront/preview/checkout/quote",
    checkoutAddress: "/api/proxy/commerce/storefront/preview/checkout/address",
    checkoutPlace: "/api/proxy/commerce/storefront/preview/checkout/place",
    ordersPanel: "/dashboard/commerce/pedidos",
    trackTemplate: "/vista-previa-tienda/pedido/{token}",
    trackApiTemplate: "/api/proxy/commerce/storefront/preview/orders/{token}",
    withdrawal: "/vista-previa-tienda/arrepentimiento",
    withdrawalApi: "/api/proxy/commerce/storefront/preview/withdrawal",
    recoverApi: null,
    // La vista previa hace pedidos de prueba: nunca tiene sesión de comprador.
    buyerApi: null,
  };
}

/** URL canónica (para SEO) de una tienda publicada. */
export function canonicalUrl(subdomain: string, storeDomain: string, path = "/"): string {
  return `https://${subdomain}.${storeDomain}${path === "/" ? "" : path}`;
}
