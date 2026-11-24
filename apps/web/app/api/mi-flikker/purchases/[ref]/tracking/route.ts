import { isPurchaseRef, PRIVATE_HEADERS, purchasesApi } from "@/lib/mi-flikker-purchases";
import { isAllowedTrackingUrl } from "@/src/storefront/mi-flikker-connect";

const go = (location: string) => new Response(null, { status: 303, headers: { ...PRIVATE_HEADERS, Location: location } });
const REASONS = ["NOT_CONFIGURED", "NO_LINK", "REVOKED", "EXPIRED", "STORE_UNAVAILABLE"];

/**
 * C5.5 — Abrir el seguimiento de una compra propia. El enlace se deriva en la
 * API recién acá y sale SOLO en el `Location` de este 303: nunca en HTML, JSON
 * para el navegador ni logs. Formulario del mismo origen (CSRF).
 */
export async function POST(req: Request, { params }: { params: Promise<{ ref: string }> }) {
  const { ref } = await params;
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  const site = req.headers.get("sec-fetch-site");
  let same = false;
  try {
    same = Boolean(origin && host) && new URL(origin!).host === host && (!site || site === "same-origin");
  } catch {
    same = false;
  }
  if (!same) return Response.json({ message: "Solicitud no válida" }, { status: 403, headers: PRIVATE_HEADERS });
  if (!isPurchaseRef(ref)) return Response.json({ message: "No encontramos esa compra." }, { status: 404, headers: PRIVATE_HEADERS });
  const back = `/mi-flikker/compras/${ref}`;
  const res = await purchasesApi(`/${ref}/tracking`, "POST");
  if (!res || res.status === 401 || res.status === 404) return go(back);
  const data = res.ok ? ((await res.json().catch(() => null)) as { available?: boolean; url?: unknown; subdomain?: unknown; reason?: unknown } | null) : null;
  if (data?.available && isAllowedTrackingUrl(data.url, String(data.subdomain ?? ""))) return go(data.url);
  const reason = REASONS.includes(String(data?.reason)) ? String(data?.reason) : "ERROR";
  return go(`${back}?seguimiento=${reason}`);
}
