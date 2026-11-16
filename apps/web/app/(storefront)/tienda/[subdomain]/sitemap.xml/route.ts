import { COMMERCE_STORE_DOMAIN } from "@/src/config/commerce";
import { getPublicStore } from "@/src/storefront/data";
import { canonicalUrl } from "@/src/storefront/links";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Sitemap de una tienda publicada: inicio y productos. */
export async function GET(_req: Request, { params }: { params: Promise<{ subdomain: string }> }) {
  const { subdomain } = await params;
  const data = await getPublicStore(subdomain);
  if (!data) return new Response("Not found", { status: 404, headers: { "X-Robots-Tag": "noindex" } });
  const urls = [
    canonicalUrl(subdomain, COMMERCE_STORE_DOMAIN),
    ...data.products.map((p) => canonicalUrl(subdomain, COMMERCE_STORE_DOMAIN, `/p/${p.slug}`)),
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `  <url><loc>${esc(u)}</loc></url>`)
    .join("\n")}\n</urlset>\n`;
  return new Response(xml, {
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=600" },
  });
}
