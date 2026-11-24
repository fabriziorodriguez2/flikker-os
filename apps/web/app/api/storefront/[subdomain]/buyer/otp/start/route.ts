import type { NextRequest } from "next/server";
import { buyerJson, callBuyerApi, notFound, sameOriginRequest, storeHostMatches } from "@/src/storefront/buyer-session";

/** C5.2 — Pedir el código de ingreso (OTP simulado fuera de producción). */
export async function POST(req: NextRequest, { params }: { params: Promise<{ subdomain: string }> }) {
  const { subdomain } = await params;
  if (!storeHostMatches(req, subdomain)) return notFound();
  if (!sameOriginRequest(req)) return buyerJson({ message: "Solicitud no válida" }, 403);
  const body = await req.text();
  if (body.length > 500) return buyerJson({ message: "Pedido demasiado grande" }, 413);
  const { status, data, retryAfter } = await callBuyerApi(req, subdomain, "buyer/otp/start", { method: "POST", body });
  const res = buyerJson(data ?? {}, status);
  if (retryAfter) res.headers.set("Retry-After", retryAfter);
  return res;
}
