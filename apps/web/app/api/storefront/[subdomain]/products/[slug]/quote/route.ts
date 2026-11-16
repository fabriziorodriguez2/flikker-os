import { NextResponse, type NextRequest } from "next/server";
import { clientIp } from "@/src/storefront/client-ip";
import { CLIENT_IP_HEADER, proxyKeyHeaders } from "@/src/storefront/data";
import { hostConfigFromEnv, isStoreSubdomain, resolveStoreHost } from "@/src/storefront/host";

const API_URL = process.env.API_URL ?? "http://localhost:3000";
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;

/**
 * Cotización pública (precio calculado en el backend). La web solo reenvía:
 * valida formato, limita el tamaño y, en un host de tiendas, exige que el
 * subdominio de la ruta sea el del host (una tienda no cotiza por otra).
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ subdomain: string; slug: string }> },
) {
  const { subdomain, slug } = await params;
  if (!isStoreSubdomain(subdomain) || !SLUG.test(slug)) {
    return NextResponse.json({ message: "No encontrado" }, { status: 404 });
  }
  const host = resolveStoreHost(req.headers.get("host"), hostConfigFromEnv(process.env));
  if (host.kind === "store" && host.subdomain !== subdomain) {
    return NextResponse.json({ message: "No encontrado" }, { status: 404 });
  }
  const body = await req.text();
  if (body.length > 8_000) return NextResponse.json({ message: "Pedido demasiado grande" }, { status: 413 });

  const ip = clientIp((name) => req.headers.get(name));
  const key = proxyKeyHeaders();
  // La IP del visitante solo viaja junto con la clave (si no, la API la ignora).
  const forwarded: Record<string, string> = ip && Object.keys(key).length ? { [CLIENT_IP_HEADER]: ip } : {};
  const res = await fetch(`${API_URL}/public/stores/${subdomain}/products/${slug}/quote`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...key,
      ...forwarded,
    },
    body: body || "{}",
    cache: "no-store",
  });
  const text = await res.text();
  return new NextResponse(text, {
    status: res.status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
