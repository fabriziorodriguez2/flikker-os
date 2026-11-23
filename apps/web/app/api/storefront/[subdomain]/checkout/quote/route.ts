import { randomUUID } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { clientIp } from "@/src/storefront/client-ip";
import { CLIENT_IP_HEADER, proxyKeyHeaders } from "@/src/storefront/data";
import { hostConfigFromEnv, isStoreSubdomain, resolveStoreHost } from "@/src/storefront/host";

const API_URL = process.env.API_URL ?? "http://localhost:3000";

/**
 * C3.2 — Cotización final del checkout de una tienda pública. Solo reenvía:
 * la API la tiene apagada (404) mientras el carrito público esté apagado.
 * Nunca registra el cuerpo (trae datos de contacto).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ subdomain: string }> }) {
  const { subdomain } = await params;
  if (!isStoreSubdomain(subdomain)) {
    return NextResponse.json({ message: "No encontrado" }, { status: 404 });
  }
  const host = resolveStoreHost(req.headers.get("host"), hostConfigFromEnv(process.env));
  if (host.kind === "store" && host.subdomain !== subdomain) {
    return NextResponse.json({ message: "No encontrado" }, { status: 404 });
  }
  const body = await req.text();
  if (body.length > 24_000) return NextResponse.json({ message: "Pedido demasiado grande" }, { status: 413 });

  const ip = clientIp((name) => req.headers.get(name));
  const key = proxyKeyHeaders();
  const forwarded: Record<string, string> = ip && Object.keys(key).length ? { [CLIENT_IP_HEADER]: ip } : {};
  // Correlación: el mismo id queda en el error de la API y vuelve al navegador.
  const requestId = randomUUID();
  const res = await fetch(`${API_URL}/public/stores/${subdomain}/checkout/quote`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-request-id": requestId, ...key, ...forwarded },
    body: body || "{}",
    cache: "no-store",
  });
  const text = await res.text();
  return new NextResponse(text, {
    status: res.status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "x-request-id": res.headers.get("x-request-id") ?? requestId },
  });
}
