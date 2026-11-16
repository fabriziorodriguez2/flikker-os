import { storeHostFromHeaders } from "./data";

const from = (h: Record<string, string>) => (name: string) => h[name] ?? null;

describe("storeHostFromHeaders", () => {
  it("el marcador del proxy decide, en cualquier entorno", () => {
    expect(storeHostFromHeaders(from({ "x-flikker-storefront": "cafe" }), "cafe", "production")).toBe(true);
    expect(storeHostFromHeaders(from({ "x-flikker-storefront": "otra" }), "cafe", "production")).toBe(false);
  });

  it("en producción nunca confía en X-Forwarded-Host", () => {
    const h = from({ host: "flikker.site", "x-forwarded-host": "cafe.flikker.uy" });
    expect(storeHostFromHeaders(h, "cafe", "production")).toBe(false);
  });

  it("en desarrollo acepta el reenvío de next dev solo si coincide el subdominio", () => {
    const h = from({ host: "localhost:3100", "x-forwarded-host": "cafe.localhost:3100" });
    expect(storeHostFromHeaders(h, "cafe", "development")).toBe(true);
    expect(storeHostFromHeaders(h, "otra", "development")).toBe(false);
  });
});
