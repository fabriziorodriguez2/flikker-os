/** @jest-environment node */
import { NextRequest } from "next/server";
import { GET as view } from "./route";
import { POST as start } from "./start/route";
import { POST as confirm } from "./confirm/route";

const TOKEN = "T".repeat(43);
const STORE = "http://cafelaesquina.localhost:3100";
const params = { params: Promise.resolve({ subdomain: "cafelaesquina", token: TOKEN }) };
const sameOrigin = { origin: STORE, "x-flikker-csrf": "1", "content-type": "application/json" };

function req(path: string, init: { method?: string; headers?: Record<string, string>; body?: string; host?: string } = {}) {
  return new NextRequest(`${STORE}${path}`, {
    method: init.method ?? "POST",
    headers: { host: init.host ?? "cafelaesquina.localhost:3100", ...init.headers },
    body: init.body,
  });
}
const base = `/api/storefront/cafelaesquina/orders/${TOKEN}/claim`;

describe("C5.4 — rutas del reclamo en la tienda", () => {
  const fetchMock = jest.fn();
  const ENV = process.env.MI_FLIKKER_ORIGIN;
  beforeAll(() => {
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  beforeEach(() => fetchMock.mockReset());
  afterAll(() => {
    if (ENV === undefined) delete process.env.MI_FLIKKER_ORIGIN;
    else process.env.MI_FLIKKER_ORIGIN = ENV;
  });

  it("consulta: reenvía con el token del enlace y agrega el enlace a Mi Flikker de la configuración del servidor", async () => {
    process.env.MI_FLIKKER_ORIGIN = "http://localhost:3100";
    fetchMock.mockResolvedValue(Response.json({ state: "AVAILABLE", phone: "+598 9•• ••• 456" }));
    const res = await view(req(base, { method: "GET" }), params);
    expect(await res.json()).toEqual({ state: "AVAILABLE", phone: "+598 9•• ••• 456", miFlikkerUrl: "http://localhost:3100/mi-flikker" });
    expect((fetchMock.mock.calls[0] as [string])[0]).toMatch(new RegExp(`/public/stores/cafelaesquina/orders/${TOKEN}/claim$`));
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("fuera del host de la tienda (vista previa, panel, otra tienda): no existe y no se llama a la API", async () => {
    for (const host of ["localhost:3100", "otratienda.localhost:3100"]) {
      expect(await (await view(req(base, { method: "GET", host }), params)).json()).toEqual({ state: "UNAVAILABLE" });
      expect((await start(req(`${base}/start`, { host, headers: sameOrigin, body: '{"confirm":true}' }), params)).status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("iniciar y confirmar exigen CSRF (encabezado propio + mismo origen)", async () => {
    const attempts: Record<string, string>[] = [{ "content-type": "application/json" }, { ...sameOrigin, origin: "https://evil.example" }, { origin: STORE }];
    for (const headers of attempts) {
      expect((await start(req(`${base}/start`, { headers, body: '{"confirm":true}' }), params)).status).toBe(403);
      expect((await confirm(req(`${base}/confirm`, { headers, body: '{"code":"123456"}' }), params)).status).toBe(403);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(Response.json({ sent: true, phone: "+598 9•• ••• 456" }));
    expect((await start(req(`${base}/start`, { headers: sameOrigin, body: '{"confirm":true}' }), params)).status).toBe(200);
    expect((fetchMock.mock.calls[0] as [string])[0]).toMatch(/\/claim\/start$/);
  });

  it("token con formato inválido: 404 sin llamar a la API", async () => {
    const bad = { params: Promise.resolve({ subdomain: "cafelaesquina", token: "corto" }) };
    expect((await view(req("/api/storefront/cafelaesquina/orders/corto/claim", { method: "GET" }), bad)).status).toBe(404);
    expect((await confirm(req("/api/storefront/cafelaesquina/orders/corto/claim/confirm", { headers: sameOrigin, body: "{}" }), bad)).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
