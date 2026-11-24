import { forwardPurchases, isPurchaseRef, PRIVATE_HEADERS } from "@/lib/mi-flikker-purchases";

/** C5.5 — Detalle de una compra propia. */
export async function GET(_req: Request, { params }: { params: Promise<{ ref: string }> }) {
  const { ref } = await params;
  if (!isPurchaseRef(ref)) return Response.json({ message: "No encontramos esa compra." }, { status: 404, headers: PRIVATE_HEADERS });
  return forwardPurchases(`/${ref}`);
}

export const dynamic = "force-dynamic";
