import { NextResponse } from "next/server";
import { getFlikkerAccountToken } from "@/lib/flikker-account-cookie";
import { isStoreSubdomain } from "@/src/storefront/host";
import { isAllowedStoreReturn, isB64Url43, storeCallbackUrl } from "@/src/storefront/mi-flikker-connect";

const API_URL = process.env.API_URL ?? "http://localhost:3000";
const NO_STORE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

const redirect = (location: string) => new NextResponse(null, { status: 303, headers: { ...NO_STORE, Location: location } });

/** Formulario enviado desde la misma pantalla del host central (CSRF). */
function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host) return false;
  if (req.headers.get("sec-fetch-site") && req.headers.get("sec-fetch-site") !== "same-origin") return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * C5.3 — Decisión de la persona en `/mi-flikker/conectar` (host central).
 *  - Aceptar: la API emite el código para ESA tienda y deriva la vuelta; acá
 *    se vuelve a validar que sea `/cuenta/vuelta` de esa tienda y se redirige
 *    con 303. El código solo existe en el `Location` de esta respuesta: nunca
 *    en HTML, JSON para el navegador ni logs.
 *  - Cancelar: vuelve a la tienda con `error=access_denied` (sin código).
 * La sesión global (`flk_account`) nunca sale de este host.
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ message: "Solicitud no válida" }, { status: 403, headers: NO_STORE });
  const form = await req.formData().catch(() => null);
  const tienda = String(form?.get("tienda") ?? "");
  const state = String(form?.get("state") ?? "");
  const challenge = String(form?.get("code_challenge") ?? "");
  const decision = String(form?.get("decision") ?? "");
  if (!isStoreSubdomain(tienda) || !isB64Url43(state) || !isB64Url43(challenge) || !["aceptar", "cancelar"].includes(decision)) {
    return NextResponse.json({ message: "Solicitud no válida" }, { status: 400, headers: NO_STORE });
  }
  const back = new URLSearchParams({ tienda, state, code_challenge: challenge, code_challenge_method: "S256" });
  const session = await getFlikkerAccountToken();
  if (!session) return redirect(`/mi-flikker/conectar?${back.toString()}`);
  const headers = { "Content-Type": "application/json", "x-flikker-account-session": session };

  if (decision === "cancelar") {
    const res = await fetch(`${API_URL}/public/flikker-account/connect/${tienda}`, { headers, cache: "no-store" }).catch(() => null);
    const data = res?.ok ? ((await res.json().catch(() => null)) as { redirectUri?: unknown } | null) : null;
    if (!isAllowedStoreReturn(data?.redirectUri, tienda)) return redirect(`/mi-flikker/conectar?${back.toString()}&aviso=error`);
    return redirect(storeCallbackUrl(data.redirectUri, { error: "access_denied", state }));
  }

  const res = await fetch(`${API_URL}/public/flikker-account/connect/${tienda}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ codeChallenge: challenge, codeChallengeMethod: "S256" }),
    cache: "no-store",
  }).catch(() => null);
  if (res?.status === 401) return redirect(`/mi-flikker/conectar?${back.toString()}`);
  const data = res?.ok ? ((await res.json().catch(() => null)) as { code?: unknown; redirectUri?: unknown } | null) : null;
  if (!data || !isB64Url43(data.code) || !isAllowedStoreReturn(data.redirectUri, tienda)) {
    return redirect(`/mi-flikker/conectar?${back.toString()}&aviso=${res?.status === 429 ? "limite" : "error"}`);
  }
  return redirect(storeCallbackUrl(data.redirectUri, { code: data.code, state }));
}
