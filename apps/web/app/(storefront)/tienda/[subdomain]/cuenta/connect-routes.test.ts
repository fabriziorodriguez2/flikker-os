/** @jest-environment node */
import { NextRequest } from "next/server";
import { GET as start } from "./conectar/route";
import { GET as callback } from "./vuelta/route";
import { pkceChallenge } from "@/src/storefront/mi-flikker-connect";
import { storeRouteHostMatches } from "@/src/storefront/buyer-session";

/**
 * C5.3 — Rutas de la tienda para "Continuar con Mi Flikker": inicio
 * (`/cuenta/conectar`) y vuelta (`/cuenta/vuelta`). Se prueban como las
 * recibe el servidor después del proxy (que ya filtró las cookies).
 */
const STORE = "http://cafelaesquina.localhost:3100";
const params = { params: Promise.resolve({ subdomain: "cafelaesquina" }) };
const STATE = "S".repeat(43);
const VERIFIER = "v".repeat(40) + "_-9";
const CODE = "C".repeat(43);
const TOKEN = "T".repeat(20) + "o_-" + "k".repeat(20);

/**
 * Como llega al route handler DESPUÉS del proxy: con el marcador
 * `x-flikker-storefront` (producción). `raw` = sin pasar por el proxy.
 */
function req(path: string, init: { headers?: Record<string, string>; host?: string; raw?: boolean } = {}) {
  const headers: Record<string, string> = { host: init.host ?? "localhost:3100", ...init.headers };
  if (!init.raw && !("x-flikker-storefront" in headers)) headers["x-flikker-storefront"] = "cafelaesquina";
  return new NextRequest(`${STORE}${path}`, { headers });
}
const cookies = (res: Response) => res.headers.getSetCookie();
const authCookie = (ret = "c") => `flk_store_auth=${STATE}.${VERIFIER}.${ret}`;

describe("C5.3 — /cuenta/conectar (inicio en la tienda)", () => {
  const ENV = { ...process.env };
  afterEach(() => {
    process.env = { ...ENV };
  });

  it("genera state + verifier en una cookie host-only, httpOnly, Lax, Path=/cuenta, 10 min; redirige al host central con el challenge S256", async () => {
    process.env.MI_FLIKKER_ORIGIN = "http://localhost:3100";
    const res = await start(req("/cuenta/conectar?volver=checkout"), params);
    expect(res.status).toBe(303);
    const [cookie] = cookies(res);
    expect(cookie).toMatch(/^flk_store_auth=[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}\.c;/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Path=\/cuenta/);
    expect(cookie).toMatch(/Max-Age=600/);
    expect(cookie).not.toMatch(/Domain=/i);
    const [state, verifier] = cookie.split(";")[0].split("=")[1].split(".");
    const location = new URL(res.headers.get("location")!);
    expect(location.origin).toBe("http://localhost:3100");
    expect(location.pathname).toBe("/mi-flikker/conectar");
    expect(Object.fromEntries(location.searchParams)).toEqual({
      tienda: "cafelaesquina",
      state,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: "S256",
    });
    // El verificador nunca sale en la URL.
    expect(location.toString()).not.toContain(verifier);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("cada inicio es distinto; sin volver=checkout, vuelve al inicio de la tienda", async () => {
    process.env.MI_FLIKKER_ORIGIN = "http://localhost:3100";
    const a = cookies(await start(req("/cuenta/conectar"), params))[0];
    const b = cookies(await start(req("/cuenta/conectar"), params))[0];
    expect(a).not.toBe(b);
    expect(a.split(";")[0]).toMatch(/\.h$/);
  });

  it("producción: solo vale el marcador del proxy; sin él, con el de otra tienda o con X-Forwarded-Host falso, no es la tienda", () => {
    const sub = "cafelaesquina";
    expect(storeRouteHostMatches(req("/cuenta/conectar"), sub, "production")).toBe(true);
    for (const r of [
      req("/cuenta/conectar", { raw: true }),
      req("/cuenta/conectar", { raw: true, host: "cafelaesquina.flikker.uy" }),
      req("/cuenta/conectar", { headers: { "x-flikker-storefront": "otratienda" } }),
      req("/cuenta/conectar", { raw: true, headers: { "x-forwarded-host": "cafelaesquina.flikker.uy" } }),
    ]) {
      expect(storeRouteHostMatches(r, sub, "production")).toBe(false);
    }
    expect(storeRouteHostMatches(req("/cuenta/conectar"), "admin", "production")).toBe(false);
  });

  it("fuera del host de la tienda (sin marcador ni host reenviado, marcador o host de otra tienda): 404 y sin cookie", async () => {
    process.env.MI_FLIKKER_ORIGIN = "http://localhost:3100";
    for (const r of [
      req("/cuenta/conectar", { raw: true }),
      req("/cuenta/conectar", { headers: { "x-flikker-storefront": "otratienda" } }),
      req("/cuenta/conectar", { raw: true, headers: { "x-forwarded-host": "otratienda.localhost:3100" } }),
    ]) {
      const res = await start(r, params);
      expect(res.status).toBe(404);
      expect(cookies(res)).toEqual([]);
    }
  });

  it("en next dev: la reescritura llega con Host localhost y el host real en x-forwarded-host (verificado en local)", async () => {
    process.env.MI_FLIKKER_ORIGIN = "http://localhost:3100";
    const res = await start(req("/cuenta/conectar", { raw: true, headers: { "x-forwarded-host": "cafelaesquina.localhost:3100" } }), params);
    expect(res.status).toBe(303);
    const other = await start(req("/cuenta/conectar", { raw: true, headers: { "x-forwarded-host": "otratienda.localhost:3100" } }), params);
    expect(other.status).toBe(404);
  });

  it("sin host central configurado o con uno inseguro: no arranca y avisa en la tienda", async () => {
    for (const origin of [undefined, "javascript:alert(1)", "http://evil.example", "https://flikker.uy/otra/ruta", "https://u:p@flikker.uy"]) {
      if (origin === undefined) delete process.env.MI_FLIKKER_ORIGIN;
      else process.env.MI_FLIKKER_ORIGIN = origin;
      const res = await start(req("/cuenta/conectar?volver=checkout"), params);
      expect([origin, res.headers.get("location")]).toEqual([origin, "/checkout?miflikker=no-disponible"]);
      expect(cookies(res)).toEqual([]);
    }
  });
});

describe("C5.3 — /cuenta/vuelta (canje en el servidor de la tienda)", () => {
  const fetchMock = jest.fn();
  beforeAll(() => {
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  beforeEach(() => fetchMock.mockReset());
  const ok = () => fetchMock.mockResolvedValue(Response.json({ token: TOKEN, expiresAt: "2026-12-22T00:00:00.000Z", buyer: { phoneMasked: "+598 9•• ••• 456" } }));
  const cleared = (res: Response) => cookies(res).some((c) => /^flk_store_auth=;/.test(c) && /Max-Age=0/.test(c) && /Path=\/cuenta/.test(c));

  it("correcto: canjea con el verificador de la cookie, emite flk_store_session, borra flk_store_auth y vuelve a una URL limpia", async () => {
    ok();
    const res = await callback(req(`/cuenta/vuelta?code=${CODE}&state=${STATE}`, { headers: { cookie: authCookie() } }), params);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/checkout");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/public\/stores\/cafelaesquina\/buyer\/connect\/exchange$/);
    expect(JSON.parse(String(init.body))).toEqual({ code: CODE, codeVerifier: VERIFIER });
    const session = cookies(res).find((c) => c.startsWith("flk_store_session="))!;
    expect(session).toContain(`flk_store_session=${TOKEN}`);
    expect(session).toMatch(/HttpOnly/i);
    expect(session).not.toMatch(/Domain=/i);
    expect(cleared(res)).toBe(true);
    // Nada del canje en el cuerpo ni en la URL de destino.
    expect(await res.text()).toBe("");
    expect(res.headers.get("location")).not.toContain(CODE);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("vuelta al inicio cuando el flujo empezó fuera del checkout", async () => {
    ok();
    const res = await callback(req(`/cuenta/vuelta?code=${CODE}&state=${STATE}`, { headers: { cookie: authCookie("h") } }), params);
    expect(res.headers.get("location")).toBe("/");
  });

  it("state incorrecto, sin cookie (vencida u otro navegador) o reutilizado: error, cookie borrada y la API no se llama", async () => {
    for (const r of [
      req(`/cuenta/vuelta?code=${CODE}&state=${"X".repeat(43)}`, { headers: { cookie: authCookie() } }),
      req(`/cuenta/vuelta?code=${CODE}&state=${STATE}`),
      req(`/cuenta/vuelta?code=${CODE}`, { headers: { cookie: authCookie() } }),
      req(`/cuenta/vuelta?code=${CODE}&state=${STATE}`, { headers: { cookie: `flk_store_auth=${STATE}.${VERIFIER}` } }),
    ]) {
      const res = await callback(r, params);
      expect(res.headers.get("location")).toBe("/checkout?miflikker=error");
      expect(cleared(res)).toBe(true);
      expect(cookies(res).some((c) => c.startsWith("flk_store_session=") && !c.startsWith("flk_store_session=;"))).toBe(false);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cancelado en Mi Flikker: avisa, borra el contexto y no canjea nada", async () => {
    const res = await callback(req(`/cuenta/vuelta?error=access_denied&state=${STATE}`, { headers: { cookie: authCookie() } }), params);
    expect(res.headers.get("location")).toBe("/checkout?miflikker=cancelado");
    expect(cleared(res)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("código con formato inválido, rechazado por la API (PKCE, vencido, consumido) o API caída a mitad: error y sin sesión", async () => {
    let res = await callback(req(`/cuenta/vuelta?code=corto&state=${STATE}`, { headers: { cookie: authCookie() } }), params);
    expect(res.headers.get("location")).toBe("/checkout?miflikker=error");
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValue(Response.json({ statusCode: 400, code: "INVALID_GRANT" }, { status: 400 }));
    res = await callback(req(`/cuenta/vuelta?code=${CODE}&state=${STATE}`, { headers: { cookie: authCookie() } }), params);
    expect(res.headers.get("location")).toBe("/checkout?miflikker=error");
    expect(cookies(res).some((c) => c.startsWith(`flk_store_session=${TOKEN}`))).toBe(false);

    fetchMock.mockRejectedValue(new Error("ECONNRESET"));
    res = await callback(req(`/cuenta/vuelta?code=${CODE}&state=${STATE}`, { headers: { cookie: authCookie() } }), params);
    expect(res.headers.get("location")).toBe("/checkout?miflikker=error");
    expect(cleared(res)).toBe(true);

    fetchMock.mockResolvedValue(Response.json({ token: "no-es-un-token" }));
    res = await callback(req(`/cuenta/vuelta?code=${CODE}&state=${STATE}`, { headers: { cookie: authCookie() } }), params);
    expect(res.headers.get("location")).toBe("/checkout?miflikker=error");
  });

  it("fuera del host de la tienda (sin marcador, marcador u host reenviado de otra tienda): 404 sin canjear", async () => {
    for (const r of [
      req(`/cuenta/vuelta?code=${CODE}&state=${STATE}`, { raw: true, headers: { cookie: authCookie() } }),
      req(`/cuenta/vuelta?code=${CODE}&state=${STATE}`, { headers: { cookie: authCookie(), "x-flikker-storefront": "otratienda" } }),
      req(`/cuenta/vuelta?code=${CODE}&state=${STATE}`, { raw: true, headers: { cookie: authCookie(), "x-forwarded-host": "otratienda.localhost:3100" } }),
    ]) {
      expect((await callback(r, params)).status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
