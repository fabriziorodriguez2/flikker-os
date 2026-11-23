import { forwardStores } from "@/lib/mi-flikker-stores";

/** C5.3 — Tiendas conectadas de la cuenta (sesiones de comprador por tienda). */
export async function GET() {
  return forwardStores("stores", "GET");
}

export const dynamic = "force-dynamic";
