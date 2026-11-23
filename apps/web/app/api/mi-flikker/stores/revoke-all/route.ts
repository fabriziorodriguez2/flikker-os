import { forwardStores, sameOriginAction } from "@/lib/mi-flikker-stores";

/** C5.3 — "Cerrar todas": revoca en el servidor todas las sesiones de tienda. */
export async function POST(req: Request) {
  if (!sameOriginAction(req)) return Response.json({ message: "Solicitud no válida" }, { status: 403 });
  return forwardStores("stores/revoke-all", "POST");
}
