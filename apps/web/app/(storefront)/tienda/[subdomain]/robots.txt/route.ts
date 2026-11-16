import { COMMERCE_STORE_DOMAIN } from "@/src/config/commerce";
import { getPublicStore, isOnStoreHost } from "@/src/storefront/data";
import { canonicalUrl } from "@/src/storefront/links";

/** robots.txt propio de cada tienda: solo se rastrea una tienda publicada en su host. */
export async function GET(_req: Request, { params }: { params: Promise<{ subdomain: string }> }) {
  const { subdomain } = await params;
  const data = await getPublicStore(subdomain);
  const allow = Boolean(data) && (await isOnStoreHost(subdomain));
  const body = allow
    ? `User-agent: *\nAllow: /\nSitemap: ${canonicalUrl(subdomain, COMMERCE_STORE_DOMAIN, "/sitemap.xml")}\n`
    : "User-agent: *\nDisallow: /\n";
  return new Response(body, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" },
  });
}
