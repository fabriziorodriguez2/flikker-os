/** @jest-environment node */
import { POST } from "./route";
import { POST as revokeAll } from "../stores/revoke-all/route";
import { POST as revokeOne } from "../stores/[sessionId]/revoke/route";
import { centralOrigin, isAllowedStoreReturn } from "@/src/storefront/mi-flikker-connect";

const session = { value: "sesion-central" as string | null };
jest.mock("@/lib/flikker-account-cookie", () => ({
  getFlikkerAccountToken: () => Promise.resolve(session.value),
}));

/**
 * C5.3 — Decisión en el host central (`/api/mi-flikker/conectar`) y piezas de
 * validación de la vuelta. El código solo puede salir en el `Location` del
 * 303 hacia `/cuenta/vuelta` de la MISMA tienda.
 */
const CENTRAL = "http://localhost:3100";
const STATE = "S".repeat(43);
const CHALLENGE = "c".repeat(43);
const CODE = "C".repeat(43);

function form(fields: Record<string, string>, headers: Record<string, string> = { origin: CENTRAL }) {
  return new Request(`${CENTRAL}/api/mi-flikker/conectar`, {
    method: "POST",
    headers: { host: "localhost:3100", "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  });
}
const base = { tienda: "cafelaesquina", state: STATE, code_challenge: CHALLENGE };

describe("C5.3 — /api/mi-flikker/conectar (host central)", () => {
  const fetchMock = jest.fn();
  beforeAll(() => {
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  beforeEach(() => {
    fetchMock.mockReset();
    session.value = "sesion-central";
  });

  it("aceptar: pide el código con la sesión central y redirige (303) a /cuenta/vuelta de ESA tienda con code + state", async () => {
    fetchMock.mockResolvedValue(Response.json({ code: CODE, redirectUri: "https://cafelaesquina.flikker.uy/cuenta/vuelta" }));
    const res = await POST(form({ ...base, decision: "aceptar" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`https://cafelaesquina.flikker.uy/cuenta/vuelta?code=${CODE}&state=${STATE}`);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/public\/flikker-account\/connect\/cafelaesquina$/);
    expect((init.headers as Record<string, string>)["x-flikker-account-session"]).toBe("sesion-central");
    expect(JSON.parse(String(init.body))).toEqual({ codeChallenge: CHALLENGE, codeChallengeMethod: "S256" });
    expect(await res.text()).toBe("");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("una vuelta que no es de esa tienda (externa, otra tienda, reservada, con query): nunca recibe el código", async () => {
    for (const redirectUri of [
      "https://evil.example/cuenta/vuelta",
      "https://otratienda.flikker.uy/cuenta/vuelta",
      "https://admin.flikker.uy/cuenta/vuelta",
      "https://cafelaesquina.flikker.uy/cuenta/vuelta?x=1",
      "https://cafelaesquina.flikker.uy/otra",
      "https://cafelaesquina.flikker.uy.evil.example/cuenta/vuelta",
      "javascript:alert(1)",
    ]) {
      fetchMock.mockResolvedValue(Response.json({ code: CODE, redirectUri }));
      const res = await POST(form({ ...base, decision: "aceptar" }));
      expect([redirectUri, res.headers.get("location")?.includes(CODE)]).toEqual([redirectUri, false]);
      expect(res.headers.get("location")).toMatch(/^\/mi-flikker\/conectar\?.*aviso=error$/);
    }
  });

  it("cancelar: vuelve a la tienda con error=access_denied y sin código", async () => {
    fetchMock.mockResolvedValue(Response.json({ redirectUri: "https://cafelaesquina.flikker.uy/cuenta/vuelta" }));
    const res = await POST(form({ ...base, decision: "cancelar" }));
    expect(res.headers.get("location")).toBe(`https://cafelaesquina.flikker.uy/cuenta/vuelta?error=access_denied&state=${STATE}`);
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].method).toBeUndefined();
  });

  it("sin sesión central (o vencida): de vuelta a la pantalla para ingresar, sin pedir códigos", async () => {
    session.value = null;
    let res = await POST(form({ ...base, decision: "aceptar" }));
    expect(res.headers.get("location")).toMatch(/^\/mi-flikker\/conectar\?tienda=cafelaesquina/);
    expect(fetchMock).not.toHaveBeenCalled();
    session.value = "vencida";
    fetchMock.mockResolvedValue(Response.json({ message: "No session" }, { status: 401 }));
    res = await POST(form({ ...base, decision: "aceptar" }));
    expect(res.headers.get("location")).not.toMatch(/aviso=/);
  });

  it("CSRF: otro origen, sin Origin o Sec-Fetch-Site cruzado → 403 sin llamar a la API; campos inválidos → 400", async () => {
    const attempts: Record<string, string>[] = [{ origin: "https://evil.example" }, {}, { origin: CENTRAL, "sec-fetch-site": "cross-site" }];
    for (const headers of attempts) {
      expect((await POST(form({ ...base, decision: "aceptar" }, headers))).status).toBe(403);
    }
    for (const bad of [
      { ...base, decision: "aceptar", tienda: "admin" },
      { ...base, decision: "aceptar", tienda: "a.b" },
      { ...base, decision: "aceptar", state: "corto" },
      { ...base, decision: "aceptar", code_challenge: "x" },
      { ...base, decision: "otra" },
    ]) {
      expect((await POST(form(bad))).status).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("límite de la API: avisa sin redirigir a la tienda", async () => {
    fetchMock.mockResolvedValue(Response.json({ code: "TOO_MANY_REQUESTS" }, { status: 429 }));
    const res = await POST(form({ ...base, decision: "aceptar" }));
    expect(res.headers.get("location")).toMatch(/aviso=limite$/);
  });
});

describe("C5.3 — Tiendas conectadas: acciones", () => {
  const fetchMock = jest.fn();
  beforeAll(() => {
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  beforeEach(() => fetchMock.mockReset());
  const action = (path: string, headers: Record<string, string>) => new Request(`${CENTRAL}${path}`, { method: "POST", headers: { host: "localhost:3100", ...headers } });
  const same = { origin: CENTRAL, "x-flikker-csrf": "1" };
  const p = (sessionId: string) => ({ params: Promise.resolve({ sessionId }) });
  const ID = "2cc7ffa5-51d7-413c-bc94-e066f7870d1a";

  it("revocar exige mismo origen y el encabezado propio; un id inválido no llega a la API", async () => {
    expect((await revokeAll(action("/api/mi-flikker/stores/revoke-all", { origin: CENTRAL }))).status).toBe(403);
    expect((await revokeOne(action(`/api/mi-flikker/stores/${ID}/revoke`, { "x-flikker-csrf": "1", origin: "https://evil.example" }), p(ID))).status).toBe(403);
    expect((await revokeOne(action("/api/mi-flikker/stores/x/revoke", same), p("../../otra"))).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(Response.json({ ok: true }));
    expect((await revokeOne(action(`/api/mi-flikker/stores/${ID}/revoke`, same), p(ID))).status).toBe(200);
    expect((fetchMock.mock.calls[0] as [string])[0]).toMatch(new RegExp(`/public/flikker-account/stores/${ID}/revoke$`));
  });
});

describe("C5.3 — validación de orígenes", () => {
  it("host central: https, o http solo para localhost fuera de producción", () => {
    expect(centralOrigin({ MI_FLIKKER_ORIGIN: "https://flikker.site" })).toBe("https://flikker.site");
    expect(centralOrigin({ MI_FLIKKER_ORIGIN: "http://localhost:3100", NODE_ENV: "development" })).toBe("http://localhost:3100");
    expect(centralOrigin({ MI_FLIKKER_ORIGIN: "http://localhost:3100", NODE_ENV: "production" })).toBeNull();
    expect(centralOrigin({ MI_FLIKKER_ORIGIN: "http://flikker.site" })).toBeNull();
    expect(centralOrigin({})).toBeNull();
  });

  it("vuelta: solo /cuenta/vuelta en {sub}.dominio por https; {sub}.localhost solo en desarrollo", () => {
    expect(isAllowedStoreReturn("https://cafe.flikker.uy/cuenta/vuelta", "cafe", { NODE_ENV: "production" })).toBe(true);
    expect(isAllowedStoreReturn("http://cafe.localhost:3100/cuenta/vuelta", "cafe", { NODE_ENV: "development" })).toBe(true);
    expect(isAllowedStoreReturn("http://cafe.localhost:3100/cuenta/vuelta", "cafe", { NODE_ENV: "production" })).toBe(false);
    expect(isAllowedStoreReturn("http://cafe.flikker.uy/cuenta/vuelta", "cafe", { NODE_ENV: "production" })).toBe(false);
    expect(isAllowedStoreReturn("https://cafe.flikker.uy:8443/cuenta/vuelta", "cafe", { NODE_ENV: "production" })).toBe(false);
    expect(isAllowedStoreReturn("https://otra.flikker.uy/cuenta/vuelta", "cafe", { NODE_ENV: "production" })).toBe(false);
    expect(isAllowedStoreReturn("https://cuenta.flikker.uy/cuenta/vuelta", "cuenta", { NODE_ENV: "production" })).toBe(false);
    expect(isAllowedStoreReturn(42, "cafe")).toBe(false);
  });
});
