import type { NextRequest } from "next/server";
import { claimAction } from "@/src/storefront/tracking/claim-routes";

type Ctx = { params: Promise<{ subdomain: string; token: string }> };

/** C5.4 — Verifica el código y vincula la compra (una sola vez). */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { subdomain, token } = await params;
  return claimAction(req, subdomain, token, "confirm");
}
