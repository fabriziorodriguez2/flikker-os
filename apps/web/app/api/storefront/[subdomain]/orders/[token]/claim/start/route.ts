import type { NextRequest } from "next/server";
import { claimAction } from "@/src/storefront/tracking/claim-routes";

type Ctx = { params: Promise<{ subdomain: string; token: string }> };

/** C5.4 — Confirmación explícita: código al celular que quien compró declaró como suyo. */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { subdomain, token } = await params;
  return claimAction(req, subdomain, token, "start");
}
