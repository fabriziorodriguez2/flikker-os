import { forwardPurchases } from "@/lib/mi-flikker-purchases";

/** C5.5 — Comercios con compras de esta cuenta (filtro). */
export async function GET() {
  return forwardPurchases("/merchants");
}

export const dynamic = "force-dynamic";
