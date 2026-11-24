/** @jest-environment node */
import { GET as list } from "./route";
import { GET as detail } from "./[ref]/route";
import { POST as tracking } from "./[ref]/tracking/route";
import { isAllowedTrackingUrl } from "@/src/storefront/mi-flikker-connect";

const session = { value: "sesion" as string | null };
jest.mock("@/lib/flikker-account-cookie", () => ({ getFlikkerAccountToken: () => Promise.resolve(session.value) }));

const REF = "2cc7ffa5-51d7-413c-bc94-e066f7870d1a";
const TOKEN = "t".repeat(43);
const ORIGIN = "http://localhost:3100";
const ctx = (ref = REF) => ({ params: Promise.resolve({ ref }) });
const post = (headers: Record<string, string> = { origin: ORIGIN }) => new Request(`${ORIGIN}/api/mi-flikker/purchases/${REF}/tracking`, { method: "POST", headers: { host: "localhost:3100", ...headers } });

describe("C5.5 — rutas de Mis compras (host central)", () => {
  const fetchMock = jest.fn();
  beforeAll(() => {
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  beforeEach(() => {
    fetchMock.mockReset();
    session.value = "sesion";
  });
  const url = () => (fetchMock.mock.calls[0] as [string])[0];

  it("lista: solo reenvía cursor y comercio (nunca una cuenta); privada y con la sesión del servidor", async () => {
    fetchMock.mockResolvedValue(Response.json({ items: [] }));
    const res = await list(new Request(`${ORIGIN}/api/mi-flikker/purchases?businessId=b&cursor=c&flikkerAccountId=otra&customerId=x`));
    expect(url()).toMatch(/\/purchases\?cursor=c&businessId=b$/);
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].headers).toEqual({ "x-flikker-account-session": "sesion" });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("sin sesión: 401 sin llamar a la API; referencia inválida: 404", async () => {
    session.value = null;
    expect((await list(new Request(`${ORIGIN}/x`))).status).toBe(401);
    session.value = "s";
    expect((await detail(new Request(`${ORIGIN}/x`), ctx("../otra"))).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("seguimiento: redirige 303 al host de ESA tienda; el token solo en Location", async () => {
    const target = `https://cafe.flikker.uy/pedido/${TOKEN}`;
    fetchMock.mockResolvedValue(Response.json({ available: true, subdomain: "cafe", url: target }));
    const res = await tracking(post(), ctx());
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(target);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await res.text()).toBe("");
  });

  it("seguimiento: destino ajeno, motivo, API caída o sin sesión vuelven al detalle sin token", async () => {
    for (const bad of [`https://evil.example/pedido/${TOKEN}`, `https://otra.flikker.uy/pedido/${TOKEN}`, `https://cafe.flikker.uy/checkout`, `https://cafe.flikker.uy/pedido/${TOKEN}?x=1`]) {
      fetchMock.mockResolvedValue(Response.json({ available: true, subdomain: "cafe", url: bad }));
      const l = (await tracking(post(), ctx())).headers.get("location")!;
      expect([bad, l]).toEqual([bad, `/mi-flikker/compras/${REF}?seguimiento=ERROR`]);
    }
    fetchMock.mockResolvedValue(Response.json({ available: false, reason: "EXPIRED" }));
    expect((await tracking(post(), ctx())).headers.get("location")).toBe(`/mi-flikker/compras/${REF}?seguimiento=EXPIRED`);
    fetchMock.mockRejectedValue(new Error("caída"));
    expect((await tracking(post(), ctx())).headers.get("location")).toContain("seguimiento=ERROR");
    session.value = null;
    expect((await tracking(post(), ctx())).headers.get("location")).toBe(`/mi-flikker/compras/${REF}`);
  });

  it("seguimiento: CSRF", async () => {
    const attempts: Record<string, string>[] = [{}, { origin: "https://evil.example" }, { origin: ORIGIN, "sec-fetch-site": "cross-site" }];
    for (const h of attempts) expect((await tracking(post(h), ctx())).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(isAllowedTrackingUrl(`http://cafe.localhost:3100/pedido/${TOKEN}`, "cafe", { NODE_ENV: "production" })).toBe(false);
  });
});
