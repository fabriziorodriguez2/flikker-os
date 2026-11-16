import type { NextRequest } from "next/server";
import { forwardStoreApi } from "@/src/storefront/forward";

type Ctx = { params: Promise<{ subdomain: string }> };

/** C3.4 — Botón de arrepentimiento de la tienda pública. */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { subdomain } = await params;
  return forwardStoreApi(req, subdomain, "withdrawal", "POST");
}
