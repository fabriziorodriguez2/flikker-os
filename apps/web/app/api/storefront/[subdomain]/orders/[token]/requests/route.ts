import { NextResponse, type NextRequest } from "next/server";
import { forwardStoreApi, validToken } from "@/src/storefront/forward";

type Ctx = { params: Promise<{ subdomain: string; token: string }> };

/** C3.4 — Solicitud del comprador (cancelación, devolución, entrega, arrepentimiento). */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { subdomain, token } = await params;
  if (!validToken(token)) return NextResponse.json({ message: "No encontramos ese pedido." }, { status: 404 });
  return forwardStoreApi(req, subdomain, `orders/${token}/requests`, "POST");
}
