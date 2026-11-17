import { getSession } from "@/lib/auth";
import { parseCallback, RESULT_CODES } from "../../mercadopago-model";

const API_URL = process.env.API_URL ?? "http://localhost:3000";
const RESULT_PATH = "/dashboard/commerce/pagos/mercadopago/resultado";

/**
 * C4.1 — Vuelta del OAuth de Mercado Pago (redirect_uri registrado). Es una
 * ruta CENTRAL del panel, nunca un subdominio de tienda.
 *
 * Se resuelve del lado del servidor: el `code` y el `state` se mandan a la API
 * con la sesión de ESTA persona (la API verifica que el state sea suyo, de su
 * negocio y de un solo uso) y se responde con una redirección a la pantalla de
 * resultado, que solo lleva un código de resultado. Así el `code` nunca queda
 * en un documento, en JavaScript del navegador, en el historial ni en un Referer.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const done = (result: string) => {
    const target = new URL(RESULT_PATH, url.origin);
    target.searchParams.set("r", RESULT_CODES.has(result) ? result : "ERROR");
    return new Response(null, {
      status: 303,
      headers: { Location: target.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  };

  const session = await getSession();
  if (!session) return done("SESSION_EXPIRED");
  // Vincular la cuenta que cobra la hace el comercio, no un admin de Flikker
  // que esté viendo el panel como el negocio.
  if (session.impersonation) return done("IMPERSONATING");
  if (!session.activeBusinessId) return done("ERROR");

  const input = parseCallback(url.searchParams);
  if (!input) return done("STATE_INVALID");

  let res: Response;
  try {
    res = await fetch(`${API_URL}/commerce/payments/mercadopago/callback`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.accessToken}`,
        "x-business-id": session.activeBusinessId,
      },
      body: JSON.stringify(input),
      cache: "no-store",
    });
  } catch {
    return done("PROVIDER_UNAVAILABLE");
  }
  const body = (await res.json().catch(() => ({}))) as { result?: unknown; code?: unknown };
  if (res.ok) return done(typeof body.result === "string" ? body.result : "CONNECTED");
  if (res.status === 401) return done("SESSION_EXPIRED");
  if (res.status === 403 && typeof body.code !== "string") return done("FORBIDDEN");
  return done(typeof body.code === "string" ? body.code : "ERROR");
}
