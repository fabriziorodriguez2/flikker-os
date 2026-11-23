/** @jest-environment node */
import { NextRequest } from "next/server";
import { POST as confirm } from "./otp/confirm/route";
import { POST as start } from "./otp/start/route";
import { GET as session } from "./session/route";
import { POST as logout } from "./logout/route";
import { POST as place } from "../checkout/place/route";

const TOKEN = "T".repeat(20) + "o_-" + "k".repeat(20);
const STORE = "http://cafelaesquina.localhost:3100";
const params = { params: Promise.resolve({ subdomain: "cafelaesquina" }) };

function req(path: string, init: { method?: string; headers?: Record<string, string>; body?: string; host?: string } = {}) {
  const url = `${STORE}${path}`;
  return new NextRequest(url, {
    method: init.method ?? "POST",
    headers: { host: init.host ?? "cafelaesquina.localhost:3100", ...init.headers },
    body: init.body,
  });
}
const sameOrigin = { origin: STORE, "x-flikker-csrf": "1", "content-type": "application/json" };

describe("C5.2 — rutas de sesión de comprador en la tienda", () => {
  const fetchMock = jest.fn();
  beforeAll(() => {
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  beforeEach(() => fetchMock.mockReset());
  const sentHeaders = () => (fetchMock.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>;

  it("confirmar: la cookie es host-only, httpOnly, SameSite=Lax; el token nunca va en el cuerpo", async () => {
    fetchMock.mockResolvedValue(Response.json({ token: TOKEN, expiresAt: "2026-12-22T00:00:00.000Z", buyer: { phoneMasked: "+598 9•• ••• 456" } }));
    const res = await confirm(req("/api/storefront/cafelaesquina/buyer/otp/confirm", { headers: sameOrigin, body: '{"phone":"099","code":"123456"}' }), params);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(TOKEN);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toContain(`flk_store_session=${TOKEN}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it("CSRF: sin el encabezado propio u Origin de otro sitio, 403 y no se llama a la API", async () => {
    for (const headers of <Record<string, string>[]>[
      { origin: STORE, "content-type": "application/json" },
      { ...sameOrigin, origin: "https://evil.example" },
      { "x-flikker-csrf": "1" },
      { ...sameOrigin, origin: "http://otratienda.localhost:3100" },
    ]) {
      for (const handler of [start, confirm, logout]) {
        const res = await handler(req("/api/storefront/cafelaesquina/buyer/x", { headers, body: "{}" }), params);
        expect(res.status).toBe(403);
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("host: desde el panel, otra tienda o un X-Forwarded-Host falso, la sesión no existe", async () => {
    for (const host of ["localhost:3100", "otratienda.localhost:3100", "api.localhost:3100"]) {
      const res = await start(req("/api/storefront/cafelaesquina/buyer/otp/start", { host, headers: { ...sameOrigin, origin: `http://${host}` }, body: "{}" }), params);
      expect(res.status).toBe(404);
      const s = await session(req("/api/storefront/cafelaesquina/buyer/session", { method: "GET", host, headers: { cookie: `flk_store_session=${TOKEN}` } }), params);
      expect(await s.json()).toEqual({ available: false, authenticated: false });
    }
    const spoof = await start(
      req("/api/storefront/cafelaesquina/buyer/otp/start", { host: "localhost:3100", headers: { ...sameOrigin, "x-forwarded-host": "cafelaesquina.localhost:3100" }, body: "{}" }),
      params,
    );
    expect(spoof.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sesión: el token viaja a la API solo por el servidor; una cookie manipulada no se reenvía", async () => {
    fetchMock.mockResolvedValue(Response.json({ authenticated: true, buyer: { phoneMasked: "x" } }));
    await session(req("/api/storefront/cafelaesquina/buyer/session", { method: "GET", headers: { cookie: `flk_store_session=${TOKEN}` } }), params);
    expect(sentHeaders()["x-commerce-buyer-session"]).toBe(TOKEN);
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(Response.json({ authenticated: false }));
    await session(req("/api/storefront/cafelaesquina/buyer/session", { method: "GET", headers: { cookie: "flk_store_session=manipulada" } }), params);
    expect(sentHeaders()["x-commerce-buyer-session"]).toBeUndefined();
  });

  it("sesión vencida en la API: se borra la cookie", async () => {
    fetchMock.mockResolvedValue(Response.json({ authenticated: false }));
    const res = await session(req("/api/storefront/cafelaesquina/buyer/session", { method: "GET", headers: { cookie: `flk_store_session=${TOKEN}` } }), params);
    expect(await res.json()).toEqual({ available: true, authenticated: false, methods: { otp: true, connect: false } });
    expect(res.headers.get("set-cookie")).toMatch(/flk_store_session=;.*Max-Age=0/i);
  });

  it("logout: revoca en la API y borra la cookie", async () => {
    fetchMock.mockResolvedValue(Response.json({ ok: true }));
    const res = await logout(req("/api/storefront/cafelaesquina/buyer/logout", { headers: { ...sameOrigin, cookie: `flk_store_session=${TOKEN}` }, body: "{}" }), params);
    expect(res.status).toBe(200);
    expect(sentHeaders()["x-commerce-buyer-session"]).toBe(TOKEN);
    expect(res.headers.get("set-cookie")).toMatch(/Max-Age=0/i);
  });

  it("confirmar pedido: con cookie exige CSRF y reenvía la sesión; sin cookie es invitado (sin cambios)", async () => {
    fetchMock.mockResolvedValue(Response.json({ order: { id: "o1" } }, { status: 201 }));
    const denied = await place(req("/api/storefront/cafelaesquina/checkout/place", { headers: { cookie: `flk_store_session=${TOKEN}`, "content-type": "application/json" }, body: "{}" }), params);
    expect(denied.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();

    await place(req("/api/storefront/cafelaesquina/checkout/place", { headers: { ...sameOrigin, cookie: `flk_store_session=${TOKEN}` }, body: "{}" }), params);
    expect(sentHeaders()["x-commerce-buyer-session"]).toBe(TOKEN);
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(Response.json({ order: { id: "o2" } }, { status: 201 }));
    await place(req("/api/storefront/cafelaesquina/checkout/place", { headers: { "content-type": "application/json" }, body: "{}" }), params);
    expect(sentHeaders()["x-commerce-buyer-session"]).toBeUndefined();
  });

  it("correlación: el pedido viaja con un x-request-id del servidor y vuelve el de la API", async () => {
    fetchMock.mockResolvedValue(new Response('{"statusCode":404,"path":"/x","requestId":"rid-api"}', { status: 404, headers: { "x-request-id": "rid-api" } }));
    const res = await place(req("/api/storefront/cafelaesquina/checkout/place", { headers: { "content-type": "application/json", "x-request-id": "del-navegador" }, body: "{}" }), params);
    const sent = sentHeaders()["x-request-id"];
    expect(sent).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent).not.toBe("del-navegador");
    expect(res.headers.get("x-request-id")).toBe("rid-api");
  });

  it("una ruta de la web que rechaza por host no llama a la API ni inventa un id de la API", async () => {
    const res = await place(req("/api/storefront/cafelaesquina/checkout/place", { host: "otra.localhost:3100", headers: { "content-type": "application/json" }, body: "{}" }), params);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: "No encontrado" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("C5.3: 'Continuar con Mi Flikker' solo si la API lo habilita Y el servidor tiene el host central configurado", async () => {
    const ENV = process.env.MI_FLIKKER_ORIGIN;
    try {
      fetchMock.mockImplementation(() => Promise.resolve(Response.json({ authenticated: false, methods: { otp: false, miFlikker: true } })));
      delete process.env.MI_FLIKKER_ORIGIN;
      let res = await session(req("/api/storefront/cafelaesquina/buyer/session", { method: "GET" }), params);
      expect((await res.json()).methods).toEqual({ otp: false, connect: false });
      process.env.MI_FLIKKER_ORIGIN = "http://localhost:3100";
      res = await session(req("/api/storefront/cafelaesquina/buyer/session", { method: "GET" }), params);
      expect((await res.json()).methods).toEqual({ otp: false, connect: true });
    } finally {
      if (ENV === undefined) delete process.env.MI_FLIKKER_ORIGIN;
      else process.env.MI_FLIKKER_ORIGIN = ENV;
    }
  });
});
