import { getFlikkerAccountToken } from "@/lib/flikker-account-cookie";

const API_URL = process.env.API_URL ?? "http://localhost:3000";
export const PRIVATE_HEADERS = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const REF = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isPurchaseRef = (v: string) => REF.test(v);

/**
 * C5.5 — Servidor central → API para "Mis compras". La identidad es SOLO la
 * sesión de la cookie host-only `flk_account`; el navegador nunca manda una
 * cuenta. Null = sin sesión.
 */
export async function purchasesApi(path: string, method: "GET" | "POST" = "GET"): Promise<Response | null> {
  const session = await getFlikkerAccountToken();
  if (!session) return null;
  return fetch(`${API_URL}/public/flikker-account/purchases${path}`, {
    method,
    headers: { "x-flikker-account-session": session },
    cache: "no-store",
  }).catch(() => new Response("{}", { status: 502 }));
}

export async function forwardPurchases(path: string): Promise<Response> {
  const res = await purchasesApi(path);
  if (!res) return Response.json({ message: "No session" }, { status: 401, headers: PRIVATE_HEADERS });
  return new Response(await res.text(), { status: res.status, headers: { "Content-Type": "application/json", ...PRIVATE_HEADERS } });
}
