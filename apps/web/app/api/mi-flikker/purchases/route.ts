import { forwardPurchases } from "@/lib/mi-flikker-purchases";

/** C5.5 — Mis compras (una página). Solo pasan el cursor y el filtro por comercio. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const out = new URLSearchParams();
  for (const k of ["cursor", "businessId"]) {
    const v = q.get(k);
    if (v) out.set(k, v);
  }
  return forwardPurchases(out.size ? `?${out.toString()}` : "");
}

export const dynamic = "force-dynamic";
