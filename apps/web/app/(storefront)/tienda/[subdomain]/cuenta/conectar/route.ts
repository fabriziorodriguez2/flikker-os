import { NextResponse, type NextRequest } from "next/server";
import { notFound, setAuthCookie, storeRouteHostMatches } from "@/src/storefront/buyer-session";
import { AUTH_COOKIE_MAX_AGE, centralOrigin, newAuthContext, returnPath, returnTargetFrom } from "@/src/storefront/mi-flikker-connect";

const NO_STORE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" };

/**
 * C5.3 — Inicio de "Continuar con Mi Flikker", en el servidor de la tienda:
 *  1. genera `state` y `code_verifier` (32 bytes cada uno);
 *  2. los guarda en `flk_store_auth` (host-only, httpOnly, Lax, `/cuenta`, 10 min);
 *  3. calcula el `code_challenge` S256;
 *  4. redirige al host central. Ningún token viaja en la URL: solo `state`
 *     (público por diseño) y el challenge.
 * Solo existe en el host real de la tienda.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ subdomain: string }> }) {
  const { subdomain } = await params;
  if (!storeRouteHostMatches(req, subdomain)) return notFound();
  const ret = returnTargetFrom(req.nextUrl.searchParams.get("volver"));
  const central = centralOrigin();
  if (!central) {
    return new NextResponse(null, { status: 303, headers: { ...NO_STORE, Location: `${returnPath(ret)}?miflikker=no-disponible` } });
  }
  const ctx = newAuthContext(ret);
  const target = new URL("/mi-flikker/conectar", central);
  target.searchParams.set("tienda", subdomain);
  target.searchParams.set("state", ctx.state);
  target.searchParams.set("code_challenge", ctx.challenge);
  target.searchParams.set("code_challenge_method", "S256");
  const res = new NextResponse(null, { status: 303, headers: { ...NO_STORE, Location: target.toString() } });
  setAuthCookie(res, req, ctx.cookieValue, AUTH_COOKIE_MAX_AGE);
  return res;
}
