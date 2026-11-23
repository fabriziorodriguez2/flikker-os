/**
 * C5.2 — Cookies que un host de tiendas (`{sub}.flikker.uy`) puede recibir.
 *
 * El proxy borra TODAS las cookies de las tiendas (la sesión del panel, la de
 * Mi Flikker y la del check-in nunca llegan) salvo dos: la sesión de
 * comprador de esa tienda, `flk_store_session`, y (C5.3, solo en `/cuenta/*`)
 * el contexto temporal del flujo con Mi Flikker, `flk_store_auth`. Las dos
 * son host-only (sin `Domain`), así que el navegador solo las manda a la
 * tienda que las emitió; igual se valida:
 *   - nombre exacto (sensible a mayúsculas);
 *   - valor con su formato exacto;
 *   - una sola vez: si llega duplicada (p. ej. otra cookie con el mismo nombre
 *     puesta para un dominio padre), no pasa ninguna.
 * La API vuelve a validar el token y que sea de ESTA tienda.
 */
export const STORE_SESSION_COOKIE = "flk_store_session";
export const STORE_SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * C5.3 — Contexto temporal de "Continuar con Mi Flikker": `state` y
 * `code_verifier` (32 bytes base64url cada uno) y a dónde volver (`c` =
 * checkout, `h` = inicio). Host-only, `Path=/cuenta`, 10 minutos. Solo pasa
 * en las rutas `/cuenta/*` de la tienda.
 */
export const STORE_AUTH_COOKIE = "flk_store_auth";
export const STORE_AUTH_VALUE = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}\.[ch]$/;
export const STORE_AUTH_PATH = "/cuenta";

const FORMATS: Record<string, RegExp> = {
  [STORE_SESSION_COOKIE]: STORE_SESSION_TOKEN,
  [STORE_AUTH_COOKIE]: STORE_AUTH_VALUE,
};

function allowedHere(name: string, pathname: string | undefined): boolean {
  if (name === STORE_SESSION_COOKIE) return true;
  return name === STORE_AUTH_COOKIE && typeof pathname === "string" && pathname.startsWith(`${STORE_AUTH_PATH}/`);
}

/**
 * `pathname` es la ruta pedida al host de la tienda (antes de reescribir):
 * decide si `flk_store_auth` puede pasar.
 */
export function filterStoreCookies(header: string | null | undefined, pathname?: string): string | null {
  if (!header || header.length > 8_192) return null;
  const seen = new Map<string, string[]>();
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    // Sin recortar dentro del nombre ni del valor: un " flk_store_session " con
    // espacios alrededor del "=" no es la cookie que emitimos.
    const rawName = part.slice(0, eq);
    const name = rawName.trimStart();
    if (name !== rawName.trim() || !(name in FORMATS) || !allowedHere(name, pathname)) continue;
    const list = seen.get(name) ?? [];
    list.push(part.slice(eq + 1));
    seen.set(name, list);
  }
  const kept: string[] = [];
  for (const name of [STORE_SESSION_COOKIE, STORE_AUTH_COOKIE]) {
    const values = seen.get(name);
    if (!values || values.length !== 1) continue;
    if (!FORMATS[name].test(values[0])) continue;
    kept.push(`${name}=${values[0]}`);
  }
  return kept.length ? kept.join("; ") : null;
}
