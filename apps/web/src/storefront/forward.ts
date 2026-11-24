import { NextResponse, type NextRequest } from "next/server";
import { clientIp } from "./client-ip";
import { CLIENT_IP_HEADER, proxyKeyHeaders } from "./data";
import { hostConfigFromEnv, isStoreSubdomain, resolveStoreHost } from "./host";

const API_URL = process.env.API_URL ?? "http://localhost:3000";

/**
 * C3.4 — Reenvío a la API pública de una tienda (seguimiento, solicitudes,
 * arrepentimiento). Mismas reglas que la cotización: subdominio válido y
 * coherente con el host, cuerpo acotado, IP del cliente para el límite por
 * IP. Nunca registra el cuerpo ni la URL (llevan el token del pedido).
 */
export async function forwardStoreApi(
  req: NextRequest,
  subdomain: string,
  path: string,
  method: "GET" | "POST",
): Promise<NextResponse> {
  if (!isStoreSubdomain(subdomain)) return NextResponse.json({ message: "No encontrado" }, { status: 404 });
  const host = resolveStoreHost(req.headers.get("host"), hostConfigFromEnv(process.env));
  if (host.kind === "store" && host.subdomain !== subdomain) {
    return NextResponse.json({ message: "No encontrado" }, { status: 404 });
  }
  const body = method === "POST" ? await req.text() : undefined;
  if (body && body.length > 8_000) return NextResponse.json({ message: "Pedido demasiado grande" }, { status: 413 });
  const ip = clientIp((name) => req.headers.get(name));
  const key = proxyKeyHeaders();
  const forwarded: Record<string, string> = ip && Object.keys(key).length ? { [CLIENT_IP_HEADER]: ip } : {};
  const res = await fetch(`${API_URL}/public/stores/${subdomain}/${path}`, {
    method,
    headers: { ...(method === "POST" ? { "Content-Type": "application/json" } : {}), ...key, ...forwarded },
    body: method === "POST" ? body || "{}" : undefined,
    cache: "no-store",
  });
  const retry = res.headers.get("retry-after");
  return new NextResponse(await res.text(), {
    status: res.status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      ...(retry ? { "Retry-After": retry } : {}),
    },
  });
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const validToken = (token: string) => TOKEN.test(token);
