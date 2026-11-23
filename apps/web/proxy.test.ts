import { NextRequest } from "next/server";
import { proxy } from "./proxy";

/**
 * C2.4 — El proxy resuelve la tienda por el encabezado Host y nada más.
 * Next comunica el rewrite y los encabezados reescritos en la respuesta
 * (`x-middleware-rewrite`, `x-middleware-request-*`).
 */
function req(url: string, headers: Record<string, string> = {}) {
  const host = new URL(url).host;
  return new NextRequest(url, { headers: { host, ...headers } });
}

const rewrittenTo = (res: Response) => {
  const target = res.headers.get("x-middleware-rewrite");
  return target ? new URL(target).pathname + new URL(target).search : null;
};
const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);
const overridden = (res: Response) => (res.headers.get("x-middleware-override-headers") ?? "").split(",");

describe("proxy — tiendas por subdominio (C2.4)", () => {
  it("reescribe {sub}.localhost a /tienda/{sub} conservando ruta y búsqueda", async () => {
    const res = await proxy(req("http://cafelaesquina.localhost:3100/p/latte?x=1"));
    expect(rewrittenTo(res)).toBe("/tienda/cafelaesquina/p/latte?x=1");
    expect(forwarded(res, "x-flikker-storefront")).toBe("cafelaesquina");
  });

  it("la tienda nunca recibe cookies (ni la sesión del panel)", async () => {
    const res = await proxy(
      req("http://cafelaesquina.localhost:3100/", { cookie: "flikker_session=%7B%22accessToken%22%3A%22x%22%7D" }),
    );
    expect(overridden(res)).not.toContain("cookie");
    expect(forwarded(res, "cookie")).toBeNull();
  });

  // C5.2 — Única excepción: la sesión de comprador de ESA tienda.
  const TOKEN = "A".repeat(20) + "b_-" + "9".repeat(20); // 43 chars base64url
  it("C5.2: deja pasar SOLO flk_store_session (con formato válido) y nada más", async () => {
    const res = await proxy(
      req("http://cafelaesquina.localhost:3100/checkout", {
        cookie: `flikker_session=%7B%22accessToken%22%3A%22x%22%7D; flk_account=${TOKEN}; flk_cs=${TOKEN}; flk_store_session=${TOKEN}; otra=1`,
      }),
    );
    expect(forwarded(res, "cookie")).toBe(`flk_store_session=${TOKEN}`);
    // También en la API de la tienda (passthrough).
    const api = await proxy(
      req("http://cafelaesquina.localhost:3100/api/storefront/cafelaesquina/buyer/session", {
        cookie: `flik_x=1; flk_store_session=${TOKEN}; flikker_session=y`,
      }),
    );
    expect(forwarded(api, "cookie")).toBe(`flk_store_session=${TOKEN}`);
  });

  it("C5.2: cookie de comprador manipulada (formato, duplicada, enorme): no pasa ninguna", async () => {
    for (const cookie of [
      "flk_store_session=corta",
      `flk_store_session=${TOKEN}x`,
      `flk_store_session=${TOKEN.slice(0, 42)}%`,
      `flk_store_session=${TOKEN}; flk_store_session=${"C".repeat(43)}`,
      `flk_store_session=${"Z".repeat(5000)}`,
      `FLK_STORE_SESSION=${TOKEN}`,
      ` flk_store_session = ${TOKEN}; flikker_session=x`,
    ]) {
      const res = await proxy(req("http://cafelaesquina.localhost:3100/", { cookie }));
      expect([cookie, forwarded(res, "cookie")]).toEqual([cookie, null]);
    }
  });

  // C5.3 — `flk_store_auth` (state + code_verifier del flujo "Continuar con
  // Mi Flikker"): solo en /cuenta/*, con su formato exacto y una sola vez.
  const AUTH = `${"S".repeat(43)}.${"v".repeat(40)}_-9.c`;
  it("C5.3: flk_store_auth pasa SOLO en /cuenta/* (junto con la sesión), nunca en el resto de la tienda", async () => {
    const cookie = `flk_store_auth=${AUTH}; flk_store_session=${TOKEN}; flk_account=${TOKEN}`;
    const back = await proxy(req("http://cafelaesquina.localhost:3100/cuenta/vuelta?code=x&state=y", { cookie }));
    expect(rewrittenTo(back)).toBe("/tienda/cafelaesquina/cuenta/vuelta?code=x&state=y");
    expect(forwarded(back, "cookie")).toBe(`flk_store_session=${TOKEN}; flk_store_auth=${AUTH}`);
    const start = await proxy(req("http://cafelaesquina.localhost:3100/cuenta/conectar", { cookie: `flk_store_auth=${AUTH}` }));
    expect(forwarded(start, "cookie")).toBe(`flk_store_auth=${AUTH}`);
    for (const path of ["/", "/checkout", "/cuentas/vuelta", "/api/storefront/cafelaesquina/buyer/session", "/p/cuenta"]) {
      const res = await proxy(req(`http://cafelaesquina.localhost:3100${path}`, { cookie }));
      expect([path, forwarded(res, "cookie")]).toEqual([path, `flk_store_session=${TOKEN}`]);
    }
  });

  it("C5.3: flk_store_auth manipulada, duplicada, enorme o con mayúsculas: no pasa (la sesión válida sí)", async () => {
    for (const bad of [
      "flk_store_auth=corta",
      `flk_store_auth=${AUTH}x`,
      `flk_store_auth=${AUTH.replace(".c", ".")}`,
      `flk_store_auth=${AUTH.replace(".c", ".zz")}`,
      `flk_store_auth=${AUTH.replace(/\./g, "-")}`,
      `flk_store_auth=${AUTH}; flk_store_auth=${AUTH}`,
      `flk_store_auth=${"A".repeat(6000)}`,
      `FLK_STORE_AUTH=${AUTH}`,
      ` flk_store_auth = ${AUTH}`,
      `flk_store_auth=${AUTH};flk_store_auth=${"T".repeat(43)}.${"v".repeat(43)}.h`,
    ]) {
      const res = await proxy(req("http://cafelaesquina.localhost:3100/cuenta/vuelta", { cookie: `${bad}; flk_store_session=${TOKEN}` }));
      expect([bad, forwarded(res, "cookie")]).toEqual([bad, `flk_store_session=${TOKEN}`]);
    }
  });

  it("C5.3: un host de tienda nunca recibe flk_account ni el panel, tampoco en /cuenta/*; el host central no se toca", async () => {
    const res = await proxy(
      req("http://cafelaesquina.localhost:3100/cuenta/conectar", {
        cookie: `flk_account=${TOKEN}; flikker_session=%7B%22accessToken%22%3A%22x%22%7D; flk_cs=${TOKEN}`,
      }),
    );
    expect(forwarded(res, "cookie")).toBeNull();
    const centralHost = await proxy(req("http://localhost:3100/mi-flikker/conectar?tienda=cafe", { cookie: `flk_account=${TOKEN}` }));
    expect(rewrittenTo(centralHost)).toBeNull();
    // Un subdominio reservado o inválido nunca llega a /cuenta/*.
    for (const host of ["http://cuenta.localhost:3100/cuenta/vuelta", "http://a.b.localhost:3100/cuenta/vuelta"]) {
      const r = await proxy(req(host, { cookie: `flk_store_auth=${AUTH}` }));
      expect(r.status).toBe(404);
    }
  });

  it("C5.2: el panel (host central) sigue recibiendo sus cookies y nunca depende de la de comprador", async () => {
    const res = await proxy(
      req("http://localhost:3100/mi-flikker", { cookie: `flk_account=${TOKEN}; flk_store_session=${TOKEN}` }),
    );
    expect(rewrittenTo(res)).toBeNull();
  });

  it("el panel dentro de un host de tiendas no existe (queda dentro de /tienda/{sub})", async () => {
    for (const path of ["/dashboard", "/login", "/api/proxy/commerce/catalog/products", "/vista-previa-tienda"]) {
      const res = await proxy(req(`http://cafelaesquina.localhost:3100${path}`));
      expect(rewrittenTo(res)).toBe(`/tienda/cafelaesquina${path}`);
      expect(res.headers.get("location")).toBeNull();
    }
  });

  it("subdominios reservados o inválidos: 404 sin tocar la app", async () => {
    for (const host of ["admin.localhost:3100", "a.b.localhost:3100", "ab.localhost:3100"]) {
      const res = await proxy(req(`http://${host}/`));
      expect(res.status).toBe(404);
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
    }
  });

  it("X-Forwarded-Host o un encabezado de tienda falsificado no cambian el tenant", async () => {
    const res = await proxy(
      req("http://localhost:3100/tienda/otra", {
        "x-forwarded-host": "cafelaesquina.localhost",
        "x-flikker-storefront": "otra",
      }),
    );
    expect(rewrittenTo(res)).toBeNull();
    // El encabezado inyectado se borra antes de llegar a la página.
    expect(overridden(res)).not.toContain("x-flikker-storefront");
    expect(forwarded(res, "x-flikker-storefront")).toBeNull();
  });

  it("los estáticos y la API de la tienda pasan tal cual", async () => {
    const res = await proxy(req("http://cafelaesquina.localhost:3100/flikker-wordmark.svg"));
    expect(rewrittenTo(res)).toBeNull();
    const api = await proxy(req("http://cafelaesquina.localhost:3100/api/storefront/cafelaesquina/products/latte/quote"));
    expect(rewrittenTo(api)).toBeNull();
  });
});

describe("proxy — panel (regresión)", () => {
  it("el dashboard y la vista previa sin sesión van al login", async () => {
    for (const path of ["/dashboard", "/dashboard/commerce", "/vista-previa-tienda", "/vista-previa-tienda/p/latte"]) {
      const res = await proxy(req(`http://localhost:3100${path}`));
      expect(res.status).toBe(307);
      expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
    }
  });

  it("las rutas públicas del panel siguen pasando sin reescritura", async () => {
    for (const path of ["/login", "/r/abc", "/api/auth/login"]) {
      const res = await proxy(req(`http://localhost:3100${path}`));
      expect(res.status).toBe(200);
      expect(rewrittenTo(res)).toBeNull();
    }
  });
});
