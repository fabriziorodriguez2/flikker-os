import { readFileSync } from "fs";
import { join } from "path";
import {
  hostConfigFromEnv,
  isPassthroughPath,
  isStoreSubdomain,
  normalizeHost,
  RESERVED_SUBDOMAINS,
  resolveStoreHost,
  storeRewritePath,
} from "./host";
import { clientIp } from "./client-ip";

const prod = { storeDomain: "flikker.uy", allowLocalhost: false };
const dev = { storeDomain: "flikker.uy", allowLocalhost: true };

describe("resolveStoreHost (C2.4)", () => {
  it("un subdominio válido de flikker.uy es una tienda", () => {
    expect(resolveStoreHost("barfraternidad.flikker.uy", prod)).toEqual({ kind: "store", subdomain: "barfraternidad" });
    expect(resolveStoreHost("cafelaesquina.flikker.uy:443", prod)).toEqual({ kind: "store", subdomain: "cafelaesquina" });
    // Mayúsculas y punto final normalizados al MISMO subdominio.
    expect(resolveStoreHost("CafeLaEsquina.Flikker.UY.", prod)).toEqual({ kind: "store", subdomain: "cafelaesquina" });
  });

  it("el apex, www, el panel y la API no son tiendas", () => {
    for (const host of ["flikker.uy", "www.flikker.uy", "flikker.site", "www.flikker.site", "api.flikker.site", "localhost:3100", "127.0.0.1:3000"]) {
      expect(resolveStoreHost(host, prod)).toEqual({ kind: "none" });
    }
  });

  it("reservados, varios niveles y formatos inválidos nunca rutean", () => {
    for (const host of [
      "api.flikker.uy",
      "admin.flikker.uy",
      "checkout.flikker.uy",
      "a.b.flikker.uy",
      "ab.flikker.uy",
      "-bar.flikker.uy",
      "bar-.flikker.uy",
      "ba--r.flikker.uy",
      `${"x".repeat(31)}.flikker.uy`,
    ]) {
      expect(resolveStoreHost(host, prod)).toEqual({ kind: "invalid" });
    }
  });

  it("dominios parecidos o con caracteres raros no se confunden con flikker.uy", () => {
    for (const host of ["cafe.flikker.uy.evil.com", "cafeflikker.uy", "cafe.notflikker.uy", "cafe.flikker.uy@evil.com", "café.flikker.uy", "[::1]", "", null, undefined]) {
      expect(resolveStoreHost(host, prod).kind).not.toBe("store");
    }
  });

  it("{sub}.localhost solo en desarrollo", () => {
    expect(resolveStoreHost("cafelaesquina.localhost:3100", dev)).toEqual({ kind: "store", subdomain: "cafelaesquina" });
    expect(resolveStoreHost("cafelaesquina.localhost:3100", prod)).toEqual({ kind: "none" });
    expect(resolveStoreHost("localhost:3100", dev)).toEqual({ kind: "none" });
  });

  it("configuración desde el entorno: en producción no acepta localhost salvo pedido explícito", () => {
    expect(hostConfigFromEnv({ NODE_ENV: "production" })).toEqual(prod);
    expect(hostConfigFromEnv({ NODE_ENV: "development" })).toEqual(dev);
    expect(hostConfigFromEnv({ NODE_ENV: "production", STOREFRONT_ALLOW_LOCALHOST: "1" }).allowLocalhost).toBe(true);
    expect(hostConfigFromEnv({ NODE_ENV: "development", STOREFRONT_ALLOW_LOCALHOST: "0" }).allowLocalhost).toBe(false);
    expect(hostConfigFromEnv({ NEXT_PUBLIC_COMMERCE_STORE_DOMAIN: "tiendas.test" }).storeDomain).toBe("tiendas.test");
  });

  it("normalizeHost descarta lo que no es un hostname", () => {
    expect(normalizeHost("Cafe.Flikker.uy:8080")).toBe("cafe.flikker.uy");
    expect(normalizeHost("cafe.flikker.uy/evil")).toBeNull();
    expect(normalizeHost("x".repeat(300))).toBeNull();
  });

  it("los reservados de la web son exactamente los de la API", () => {
    const api = readFileSync(join(__dirname, "../../../api/src/modules/commerce/subdomain.ts"), "utf8");
    const block = api.slice(api.indexOf("new Set(["), api.indexOf("]);", api.indexOf("new Set([")));
    const fromApi = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
    expect([...RESERVED_SUBDOMAINS].sort()).toEqual(fromApi);
    expect(isStoreSubdomain("barfraternidad")).toBe(true);
    expect(isStoreSubdomain("www")).toBe(false);
  });

  it("en un host de tiendas solo pasan los estáticos y la API de la tienda; robots y sitemap son de cada tienda", () => {
    expect(isPassthroughPath("/flikker-wordmark.svg")).toBe(true);
    expect(isPassthroughPath("/api/storefront/cafe/products/latte/quote")).toBe(true);
    for (const path of ["/robots.txt", "/sitemap.xml", "/dashboard", "/login", "/api/proxy/commerce/catalog", "/api/auth/login", "/vista-previa-tienda", "/p/latte"]) {
      expect(isPassthroughPath(path)).toBe(false);
    }
    expect(storeRewritePath("cafe", "/")).toBe("/tienda/cafe");
    expect(storeRewritePath("cafe", "/p/latte")).toBe("/tienda/cafe/p/latte");
    expect(storeRewritePath("cafe", "/dashboard")).toBe("/tienda/cafe/dashboard");
  });
});

describe("clientIp", () => {
  const from = (h: Record<string, string>) => (name: string) => h[name] ?? null;
  it("prefiere el encabezado del borde y, en X-Forwarded-For, la última entrada", () => {
    expect(clientIp(from({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "1.1.1.1" }))).toBe("203.0.113.9");
    expect(clientIp(from({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" }))).toBe("203.0.113.7");
    expect(clientIp(from({ "x-real-ip": "<script>" }))).toBeNull();
    expect(clientIp(from({}))).toBeNull();
  });
});
