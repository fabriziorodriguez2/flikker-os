import type { NextRequest } from "next/server";
import { buyerJson, buyerToken, callBuyerApi, clearBuyerCookie, notFound, sameOriginRequest, storeHostMatches } from "@/src/storefront/buyer-session";

/** C5.2 — Cerrar sesión: revoca la sesión en la base y borra la cookie. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ subdomain: string }> }) {
  const { subdomain } = await params;
  if (!storeHostMatches(req, subdomain)) return notFound();
  if (!sameOriginRequest(req)) return buyerJson({ message: "Solicitud no válida" }, 403);
  const token = buyerToken(req);
  if (token) await callBuyerApi(req, subdomain, "buyer/logout", { method: "POST", token });
  const res = buyerJson({ ok: true });
  clearBuyerCookie(res, req);
  return res;
}
