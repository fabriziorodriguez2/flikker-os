import { getFlikkerAccountToken } from "@/lib/flikker-account-cookie";

const API_URL = process.env.API_URL ?? "http://localhost:3000";
const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * C5.3 — Proxy servidor → API para "Tiendas conectadas" (Mi Flikker →
 * Cuenta). La sesión global sale de la cookie host-only `flk_account` y viaja
 * solo en el encabezado hacia la API. Las acciones exigen el mismo origen.
 */
export function sameOriginAction(req: Request): boolean {
  if (req.headers.get("x-flikker-csrf") !== "1") return false;
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function forwardStores(path: string, method: "GET" | "POST"): Promise<Response> {
  const session = await getFlikkerAccountToken();
  if (!session) return Response.json({ message: "No session" }, { status: 401, headers: NO_STORE });
  const res = await fetch(`${API_URL}/public/flikker-account/${path}`, {
    method,
    headers: { "x-flikker-account-session": session },
    cache: "no-store",
  }).catch(() => null);
  if (!res) return Response.json({ message: "No disponible" }, { status: 502, headers: NO_STORE });
  return new Response(await res.text(), {
    status: res.status,
    headers: { "Content-Type": "application/json", ...NO_STORE },
  });
}
