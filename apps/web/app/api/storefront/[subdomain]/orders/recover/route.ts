import type { NextRequest } from "next/server";
import { forwardStoreApi } from "@/src/storefront/forward";

type Ctx = { params: Promise<{ subdomain: string }> };

/** C3.4 — Recuperar el enlace de seguimiento (respuesta siempre igual). */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { subdomain } = await params;
  return forwardStoreApi(req, subdomain, "orders/recover", "POST");
}
