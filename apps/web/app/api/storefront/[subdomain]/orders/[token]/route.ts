import { NextResponse, type NextRequest } from "next/server";
import { forwardStoreApi, validToken } from "@/src/storefront/forward";

type Ctx = { params: Promise<{ subdomain: string; token: string }> };

/** C3.4 — Seguimiento del pedido (solo el token del enlace). */
export async function GET(req: NextRequest, { params }: Ctx) {
  const { subdomain, token } = await params;
  if (!validToken(token)) return NextResponse.json({ message: "No encontramos ese pedido." }, { status: 404 });
  return forwardStoreApi(req, subdomain, `orders/${token}`, "GET");
}
