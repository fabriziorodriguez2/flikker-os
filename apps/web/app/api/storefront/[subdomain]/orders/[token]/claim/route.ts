import type { NextRequest } from "next/server";
import { claimView } from "@/src/storefront/tracking/claim-routes";

type Ctx = { params: Promise<{ subdomain: string; token: string }> };

/** C5.4 — ¿Se puede sumar esta compra a Mi Flikker? */
export async function GET(req: NextRequest, { params }: Ctx) {
  const { subdomain, token } = await params;
  return claimView(req, subdomain, token);
}

export const dynamic = "force-dynamic";
