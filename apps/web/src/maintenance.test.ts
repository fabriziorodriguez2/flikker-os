/** @jest-environment node */
import { NextRequest } from "next/server";
import { MAINTENANCE_RETRY_AFTER, maintenanceEnabled, maintenanceHtml, passesMaintenance } from "./maintenance";
import { proxy } from "../proxy";

const req = (path: string, init: { method?: string; cookie?: string } = {}) =>
  new NextRequest(`https://flikker.site${path}`, { method: init.method ?? "GET", headers: init.cookie ? { cookie: init.cookie } : {} });
const SESSION = `flikker_session=${encodeURIComponent(JSON.stringify({ accessToken: "a.b.c", refreshToken: "r", user: { id: "u" } }))}`;

describe("modo mantenimiento", () => {
  const env = process.env.MAINTENANCE_MODE;
  afterEach(() => {
    if (env === undefined) delete process.env.MAINTENANCE_MODE;
    else process.env.MAINTENANCE_MODE = env;
  });

  it("encendido por defecto (sin variable); solo se apaga explícitamente", () => {
    expect(maintenanceEnabled({})).toBe(true);
    for (const v of ["1", "true", "ON", "", "otra"]) expect(maintenanceEnabled({ MAINTENANCE_MODE: v })).toBe(true);
    for (const v of ["0", "false", "OFF"]) expect(maintenanceEnabled({ MAINTENANCE_MODE: v })).toBe(false);
  });

  it("todas las páginas (también internas y con sesión): 503 con Retry-After, sin caché, sin indexar y sin redirigir", async () => {
    process.env.MAINTENANCE_MODE = "1";
    for (const path of ["/", "/login", "/dashboard", "/dashboard/customers/123", "/mi-flikker", "/mi-flikker/abc", "/c/negocio", "/platform", "/onboarding", "/checkout/x", "/l/qr-mostrador"]) {
      for (const cookie of [undefined, SESSION]) {
        const res = await proxy(req(path, { cookie }));
        expect([path, res.status]).toEqual([path, 503]);
        expect(res.headers.get("retry-after")).toBe(MAINTENANCE_RETRY_AFTER);
        expect(res.headers.get("cache-control")).toContain("no-store");
        expect(res.headers.get("x-robots-tag")).toContain("noindex");
        expect(res.headers.get("location")).toBeNull();
        expect(res.headers.get("x-middleware-rewrite")).toBeNull();
        expect(res.headers.get("x-middleware-next")).toBeNull();
        const html = await res.text();
        expect(html).toContain("Estamos preparando algo nuevo.");
        expect(html).not.toMatch(/<form|<input|dashboard|password/i);
      }
    }
  });

  it("las rutas /api de la web (login, sesión, Mi Flikker): 503 JSON", async () => {
    process.env.MAINTENANCE_MODE = "1";
    for (const path of ["/api/auth/login", "/api/mi-flikker/places", "/api/proxy/customers", "/api/checkin/x", "/api/platform/x"]) {
      const res = await proxy(req(path, { method: "POST", cookie: SESSION }));
      expect([path, res.status]).toEqual([path, 503]);
      expect(await res.json()).toEqual({ message: "Flikker está en mantenimiento." });
    }
  });

  it("los recursos de la pantalla y el widget embebido siguen disponibles", async () => {
    process.env.MAINTENANCE_MODE = "1";
    for (const path of ["/flikker-wordmark-white.svg", "/icon.svg", "/favicon.ico", "/_next/static/chunks/a.js", "/widget.js", "/api/widget/abc"]) {
      expect([path, passesMaintenance(path)]).toEqual([path, true]);
      const res = await proxy(req(path));
      expect([path, res.status]).toEqual([path, 200]);
    }
    for (const path of ["/api/auth/x.js", "/mi-flikker", "/dashboard"]) expect([path, passesMaintenance(path)]).toEqual([path, false]);
  });

  it("apagado (MAINTENANCE_MODE=0): el proxy se comporta como antes (solo actúa sobre el panel)", async () => {
    process.env.MAINTENANCE_MODE = "0";
    const home = await proxy(req("/"));
    expect(home.status).toBe(200);
    expect(home.headers.get("x-middleware-next")).toBe("1");
    const panel = await proxy(req("/dashboard"));
    expect(panel.headers.get("location")).toMatch(/\/login$/);
  });

  it("el healthcheck de Railway ve la aplicación (si no, el despliegue falla); cualquier otro host, el mantenimiento", async () => {
    process.env.MAINTENANCE_MODE = "1";
    const hc = new NextRequest("http://healthcheck.railway.app/login", { headers: { host: "healthcheck.railway.app" } });
    expect((await proxy(hc)).status).toBe(200);
    for (const host of ["flikker.site", "healthcheck.railway.app.evil.com", "x.healthcheck.railway.app"]) {
      const r = new NextRequest(`https://${host}/login`, { headers: { host } });
      expect([host, (await proxy(r)).status]).toEqual([host, 503]);
    }
  });

  it("el contenido: textos pedidos, contacto de soporte y responsive", () => {
    const html = maintenanceHtml("598 91 624 988");
    for (const t of ["Estamos preparando algo nuevo.", "Flikker no estará disponible temporalmente mientras trabajamos en mejoras para nuestros comercios y clientes.", "1.º de enero de 2027", "Gracias por acompañarnos. Nos vemos pronto.", "https://wa.me/59891624988", 'name="viewport"']) expect(html).toContain(t);
    expect(maintenanceHtml(null)).not.toContain("wa.me");
  });
});
