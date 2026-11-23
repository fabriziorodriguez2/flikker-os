import { forwardStores, sameOriginAction } from "@/lib/mi-flikker-stores";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** C5.3 — Revoca UNA sesión de tienda de esta cuenta (efectiva en el servidor). */
export async function POST(req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  if (!sameOriginAction(req)) return Response.json({ message: "Solicitud no válida" }, { status: 403 });
  const { sessionId } = await params;
  if (!UUID.test(sessionId)) return Response.json({ message: "No encontrado" }, { status: 404 });
  return forwardStores(`stores/${sessionId}/revoke`, "POST");
}
