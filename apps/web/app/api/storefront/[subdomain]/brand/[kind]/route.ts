import { NextResponse } from "next/server";
import { proxyKeyHeaders } from "@/src/storefront/data";
import { isStoreSubdomain } from "@/src/storefront/host";

const API_URL = process.env.API_URL ?? "http://localhost:3000";

/** Logo o portada de una tienda publicada (guardados en la base desde C1), con caché por versión. */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ subdomain: string; kind: string }> },
) {
  const { subdomain, kind } = await params;
  if (!isStoreSubdomain(subdomain) || (kind !== "logo" && kind !== "cover")) {
    return new NextResponse(null, { status: 404 });
  }
  const v = new URL(req.url).searchParams.get("v");
  const qs = v && /^[0-9a-f]{16}$/.test(v) ? `?v=${v}` : "";
  const res = await fetch(`${API_URL}/public/stores/${subdomain}/brand/${kind}${qs}`, {
    headers: proxyKeyHeaders(),
    cache: "no-store",
  });
  if (!res.ok) return new NextResponse(null, { status: res.status === 404 ? 404 : 502 });
  return new NextResponse(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "application/octet-stream",
      "Cache-Control": res.headers.get("cache-control") ?? "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
