import type { NextRequest } from "next/server";
import { buyerJson, buyerToken, callBuyerApi, clearBuyerCookie, storeHostMatches } from "@/src/storefront/buyer-session";
import { centralOrigin } from "@/src/storefront/mi-flikker-connect";

/**
 * C5.2 — Estado de la sesión de comprador. `available: false` cuando el
 * ingreso no existe en esta tienda (apagado, sin publicar o fuera del host
 * de la tienda): la tienda sigue funcionando como invitado. `methods` dice
 * qué formas de ingreso mostrar (código; Mi Flikker, C5.3).
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ subdomain: string }> }) {
  const { subdomain } = await params;
  if (!storeHostMatches(req, subdomain)) return buyerJson({ available: false, authenticated: false });
  const token = buyerToken(req);
  const { status, data } = await callBuyerApi(req, subdomain, "buyer/session", { method: "GET", token });
  if (status === 404) return buyerJson({ available: false, authenticated: false });
  if (status !== 200 || !data) return buyerJson({ available: true, authenticated: false, error: true });
  // C5.3 — "Continuar con Mi Flikker" solo si la API lo habilita Y este
  // servidor sabe a qué host central mandar (configuración del servidor).
  const api = (data.methods ?? {}) as { otp?: boolean; miFlikker?: boolean };
  const methods = { otp: api.otp !== false, connect: api.miFlikker === true && centralOrigin() !== null };
  const res = buyerJson({ available: true, ...data, methods });
  if (token && data.authenticated !== true) clearBuyerCookie(res, req);
  return res;
}

export const dynamic = "force-dynamic";
