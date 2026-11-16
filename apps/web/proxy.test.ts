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
