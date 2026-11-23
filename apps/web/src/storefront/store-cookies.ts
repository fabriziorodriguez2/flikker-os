/**
 * C5.2 — Cookies que un host de tiendas (`{sub}.flikker.uy`) puede recibir.
 *
 * El proxy borra TODAS las cookies de las tiendas (la sesión del panel, la de
 * Mi Flikker y la del check-in nunca llegan) salvo una: la sesión de
 * comprador de esa tienda, `flk_store_session`. Es host-only (sin `Domain`),
 * así que el navegador solo la manda a la tienda que la emitió; igual se
 * valida:
 *   - nombre exacto (sensible a mayúsculas);
 *   - valor con el formato del token (43 caracteres base64url);
 *   - una sola vez: si llega duplicada (p. ej. otra cookie con el mismo nombre
 *     puesta para un dominio padre), no pasa ninguna.
 * La API vuelve a validar el token y que sea de ESTA tienda.
 */
export const STORE_SESSION_COOKIE = "flk_store_session";
export const STORE_SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/;

const ALLOWED = new Set([STORE_SESSION_COOKIE]);

export function filterStoreCookies(header: string | null | undefined): string | null {
  if (!header || header.length > 8_192) return null;
  const seen = new Map<string, string[]>();
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    // Sin recortar dentro del nombre ni del valor: un " flk_store_session " con
    // espacios alrededor del "=" no es la cookie que emitimos.
    const rawName = part.slice(0, eq);
    const name = rawName.trimStart();
    if (name !== rawName.trim() || !ALLOWED.has(name)) continue;
    const list = seen.get(name) ?? [];
    list.push(part.slice(eq + 1));
    seen.set(name, list);
  }
  const kept: string[] = [];
  for (const [name, values] of seen) {
    if (values.length !== 1) continue;
    if (!STORE_SESSION_TOKEN.test(values[0])) continue;
    kept.push(`${name}=${values[0]}`);
  }
  return kept.length ? kept.join("; ") : null;
}
