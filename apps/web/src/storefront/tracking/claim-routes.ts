import { NextResponse, type NextRequest } from "next/server";
import { sameOriginRequest, storeHostMatches } from "../buyer-session";
import { forwardStoreApi, validToken } from "../forward";
import { centralOrigin } from "../mi-flikker-connect";

const PRIVATE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: PRIVATE });

/**
 * C5.4 — "Sumá esta compra a Mi Flikker" desde el seguimiento. Solo en el host
 * real de la tienda (nunca en la vista previa ni en el panel) y, para iniciar
 * o confirmar, con protección CSRF. El teléfono nunca viaja desde acá: la API
 * usa el que quien compró declaró al comprar. Nunca registra cuerpo ni URL
 * (llevan el token del pedido y el código).
 */
export async function claimView(req: NextRequest, subdomain: string, token: string) {
  if (!validToken(token)) return json({ message: "No encontramos ese pedido." }, 404);
  if (!storeHostMatches(req, subdomain)) return json({ state: "UNAVAILABLE" });
  const res = await forwardStoreApi(req, subdomain, `orders/${token}/claim`, "GET");
  if (res.status !== 200) return res;
  const data = (await res.json()) as Record<string, unknown>;
  const central = centralOrigin();
  return json({ ...data, miFlikkerUrl: central ? `${central}/mi-flikker` : null });
}

export async function claimAction(req: NextRequest, subdomain: string, token: string, action: "start" | "confirm") {
  if (!validToken(token) || !storeHostMatches(req, subdomain)) return json({ message: "No encontramos ese pedido." }, 404);
  if (!sameOriginRequest(req)) return json({ message: "Solicitud no válida" }, 403);
  return forwardStoreApi(req, subdomain, `orders/${token}/claim/${action}`, "POST");
}
