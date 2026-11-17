/** @jest-environment node */
import { getSession } from "@/lib/auth";
import { GET } from "./route";

jest.mock("@/lib/auth", () => ({ getSession: jest.fn() }));
const session = getSession as jest.MockedFunction<typeof getSession>;
const SESSION = {
  accessToken: "jwt-del-panel",
  refreshToken: "r",
  user: {},
  memberships: [],
  activeBusinessId: "biz-1",
} as unknown as Awaited<ReturnType<typeof getSession>>;

const CB = "http://localhost:3100/dashboard/commerce/pagos/mercadopago/callback";
const call = (qs: string) => GET(new Request(`${CB}?${qs}`));
const location = (res: Response) => new URL(res.headers.get("Location")!);

describe("C4.1 — vuelta del OAuth de Mercado Pago (route handler)", () => {
  const fetchMock = jest.fn();
  beforeAll(() => {
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  beforeEach(() => {
    fetchMock.mockReset();
    session.mockResolvedValue(SESSION);
  });

  it("manda state + code a la API con la sesión y redirige al resultado sin el code", async () => {
    fetchMock.mockResolvedValue(Response.json({ result: "CONNECTED" }));
    const res = await call("code=TG-abc123&state=st-xyz");
    expect(res.status).toBe(303);
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const to = location(res);
    expect(to.pathname).toBe("/dashboard/commerce/pagos/mercadopago/resultado");
    expect(Object.fromEntries(to.searchParams)).toEqual({ r: "CONNECTED" });
    expect(to.toString()).not.toContain("TG-abc123");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/commerce\/payments\/mercadopago\/callback$/);
    expect(JSON.parse(init.body as string)).toEqual({ state: "st-xyz", code: "TG-abc123" });
    expect(init.headers).toMatchObject({ Authorization: "Bearer jwt-del-panel", "x-business-id": "biz-1" });
  });

  it("errores de la API: solo viaja un código de la lista cerrada", async () => {
    fetchMock.mockResolvedValue(Response.json({ code: "STATE_REUSED", message: "x" }, { status: 409 }));
    expect(location(await call("code=c&state=s")).searchParams.get("r")).toBe("STATE_REUSED");
    fetchMock.mockResolvedValue(Response.json({ code: "<b>raro</b>" }, { status: 400 }));
    expect(location(await call("code=c&state=s")).searchParams.get("r")).toBe("ERROR");
    fetchMock.mockResolvedValue(Response.json({}, { status: 401 }));
    expect(location(await call("code=c&state=s")).searchParams.get("r")).toBe("SESSION_EXPIRED");
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));
    expect(location(await call("code=c&state=s")).searchParams.get("r")).toBe("PROVIDER_UNAVAILABLE");
  });

  it("rechazo en Mercado Pago también pasa por la API (consume el state)", async () => {
    fetchMock.mockResolvedValue(Response.json({ result: "DENIED" }));
    expect(location(await call("error=access_denied&state=s")).searchParams.get("r")).toBe("DENIED");
    expect(JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string)).toEqual({ state: "s", error: "access_denied" });
  });

  it("sin sesión, suplantando un negocio o sin state: no llama a la API", async () => {
    session.mockResolvedValueOnce(null);
    expect(location(await call("code=c&state=s")).searchParams.get("r")).toBe("SESSION_EXPIRED");
    session.mockResolvedValueOnce({ ...SESSION!, impersonation: { accessToken: "x", businessId: "b", businessName: "", businessSlug: "", startedAt: "" } });
    expect(location(await call("code=c&state=s")).searchParams.get("r")).toBe("IMPERSONATING");
    expect(location(await call("code=c")).searchParams.get("r")).toBe("STATE_INVALID");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
