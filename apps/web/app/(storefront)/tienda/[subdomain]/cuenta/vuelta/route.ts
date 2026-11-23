import { NextResponse, type NextRequest } from "next/server";
import { callBuyerApi, clearAuthCookie, notFound, setBuyerCookie, storeRouteHostMatches } from "@/src/storefront/buyer-session";
import { isB64Url43, parseAuthCookie, returnPath, sameSecret, type ReturnTarget } from "@/src/storefront/mi-flikker-connect";
import { STORE_AUTH_COOKIE, STORE_SESSION_TOKEN } from "@/src/storefront/store-cookies";

const NO_STORE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" };

/** Redirección relativa (el navegador la resuelve contra el host de la tienda), sin parámetros de autorización. */
function back(req: NextRequest, ret: ReturnTarget, outcome?: "cancelado" | "error") {
  const location = outcome ? `${returnPath(ret)}?miflikker=${outcome}` : returnPath(ret);
  const res = new NextResponse(null, { status: 303, headers: { ...NO_STORE, Location: location } });
  clearAuthCookie(res, req);
  return res;
}

/**
 * C5.3 — Vuelta de Mi Flikker, en el servidor de la tienda:
 *  1. valida `state` contra `flk_store_auth` (comparación en tiempo constante);
 *  2. recupera el `code_verifier`;
 *  3–5. canjea código + verificador en la API, que verifica PKCE, la tienda
 *     y el consumo de un solo uso, y devuelve la identidad autorizada;
 *  6–7. emite `flk_store_session` (host-only de ESTA tienda);
 *  8. borra `flk_store_auth` (siempre, también si algo falla);
 *  9. redirige a una URL limpia.
 * El código nunca llega al HTML ni a una respuesta para el frontend, y no se
 * registra (tampoco en los logs de desarrollo: ver `next.config.ts`).
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ subdomain: string }> }) {
  const { subdomain } = await params;
  if (!storeRouteHostMatches(req, subdomain)) return notFound();
  const ctx = parseAuthCookie(req.cookies.get(STORE_AUTH_COOKIE)?.value);
  const ret: ReturnTarget = ctx?.ret ?? "c";
  const q = req.nextUrl.searchParams;
  const state = q.get("state");
  // Sin contexto (vencido, otro navegador, cookie borrada) o state distinto: no se canjea nada.
  if (!ctx || !isB64Url43(state) || !sameSecret(state, ctx.state)) return back(req, ret, "error");
  if (q.get("error") === "access_denied") return back(req, ret, "cancelado");
  const code = q.get("code");
  if (!isB64Url43(code)) return back(req, ret, "error");
  let result: Awaited<ReturnType<typeof callBuyerApi>>;
  try {
    result = await callBuyerApi(req, subdomain, "buyer/connect/exchange", {
      method: "POST",
      body: JSON.stringify({ code, codeVerifier: ctx.verifier }),
    });
  } catch {
    // API caída o conexión perdida a mitad del canje: el código (60 s, un uso) se descarta.
    return back(req, ret, "error");
  }
  const token = result.data?.token;
  if (result.status !== 200 || typeof token !== "string" || !STORE_SESSION_TOKEN.test(token)) {
    return back(req, ret, "error");
  }
  const res = back(req, ret);
  setBuyerCookie(res, req, token);
  return res;
}
