import type { NextRequest } from "next/server";
import { buyerJson, callBuyerApi, notFound, sameOriginRequest, setBuyerCookie, storeHostMatches } from "@/src/storefront/buyer-session";
import { STORE_SESSION_TOKEN } from "@/src/storefront/store-cookies";

/**
 * C5.2 — Confirmar el código. El token de la sesión NUNCA llega al navegador
 * en el cuerpo: queda solo en la cookie host-only httpOnly de esta tienda.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ subdomain: string }> }) {
  const { subdomain } = await params;
  if (!storeHostMatches(req, subdomain)) return notFound();
  if (!sameOriginRequest(req)) return buyerJson({ message: "Solicitud no válida" }, 403);
  const body = await req.text();
  if (body.length > 500) return buyerJson({ message: "Pedido demasiado grande" }, 413);
  const { status, data } = await callBuyerApi(req, subdomain, "buyer/otp/confirm", { method: "POST", body });
  const token = typeof data?.token === "string" ? data.token : null;
  if (status !== 200 || !token || !STORE_SESSION_TOKEN.test(token)) {
    return buyerJson(data && status !== 200 ? { code: data.code, message: data.message } : { message: "No pudimos iniciar la sesión." }, status === 200 ? 502 : status);
  }
  const res = buyerJson({ authenticated: true, expiresAt: data!.expiresAt, buyer: data!.buyer });
  setBuyerCookie(res, req, token);
  return res;
}
