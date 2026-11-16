import React from "react";
import { readFileSync } from "fs";
import { join } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { contrast, storeTheme } from "./brand";
import type { StorefrontData, StorefrontProductCard, StorefrontProductData, StorefrontStore } from "./contract";
import {
  BACKGROUNDS,
  CARD_STYLES,
  CATALOG_DENSITIES,
  CATALOG_LAYOUTS,
  colorProblem,
  DEFAULT_SETTINGS,
  HERO_ALIGNS,
  HERO_LAYOUTS,
  LOCKED_SECTIONS,
  normalizeSettings,
  OPTIONAL_SECTIONS,
  TYPOGRAPHY_KEYS,
  type ThemeSettings,
} from "./design";
import { applyDraft, applyDraftToProduct, isDraftMessage, DRAFT_MESSAGE, type DesignDraft } from "./design-draft";
import { previewLinks, publicLinks } from "./links";
import { getStorefrontTheme, themeEntries } from "./themes/registry";

jest.mock("next/navigation", () => ({ useSearchParams: () => null }));

const API_DIR = join(__dirname, "../../../api/src/modules/commerce/design");
const apiRules = readFileSync(join(API_DIR, "design-rules.ts"), "utf8");
const apiCatalog = readFileSync(join(API_DIR, "theme-catalog.ts"), "utf8");
/** Lee un `export const X = [ ... ] as const` del archivo de la API. */
function apiList(name: string): string[] {
  const start = apiRules.indexOf(`export const ${name} = [`);
  const block = apiRules.slice(start, apiRules.indexOf("]", start));
  return [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

const store = (patch: Partial<StorefrontStore> = {}): StorefrontStore => ({
  subdomain: "tienda",
  name: "Almacén Norte",
  description: "Objetos de diseño y cerámica hecha a mano.",
  logo: null,
  cover: null,
  colors: { primary: "#1f3a5f", secondary: "#d9a441" },
  currency: "UYU",
  timezone: "America/Montevideo",
  contact: { phone: "099 111 222", email: "hola@almacen.test" },
  location: { address: "Sarandí 500", city: "Montevideo", region: null, coordinates: null },
  fulfillment: { pickup: true, delivery: false, prepTimeMinutes: null, minOrderAmount: null, zones: [] },
  hours: { order: { mon: [{ open: "10:00", close: "19:00" }] }, pickup: null, delivery: null, closedDates: [], openNow: true },
  policies: { buyerInstructions: null, cancellationPolicy: "Cambios dentro de los 7 días." },
  ...patch,
});
const card = (i: number, patch: Partial<StorefrontProductCard> = {}): StorefrontProductCard => ({
  id: `p${i}`,
  slug: `producto-${i}`,
  name: `Producto ${i}`,
  description: "Descripción",
  categoryId: "c1",
  currency: "UYU",
  price: "1200.00",
  priceTo: null,
  compareAtPrice: null,
  hasVariants: false,
  customizable: false,
  available: true,
  image: null,
  ...patch,
});
const data = (settings: ThemeSettings = DEFAULT_SETTINGS, patch: Partial<StorefrontData> = {}): StorefrontData => ({
  mode: "public",
  store: store(),
  design: { theme: { key: "standard", version: 1 }, settings },
  categories: [{ id: "c1", slug: "ceramica", name: "Cerámica", description: null }],
  products: [card(1), card(2, { available: false }), card(3, { hasVariants: true, priceTo: "1800.00", customizable: true })],
  featured: [],
  preview: null,
  ordering: { enabled: false, cart: "off", cartScope: "public:test" },
  ...patch,
});
const product = (settings: ThemeSettings = DEFAULT_SETTINGS, themeKey = "standard"): StorefrontProductData => ({
  store: store(),
  design: { theme: { key: themeKey, version: 1 }, settings },
  category: null,
  preview: null,
  ordering: { enabled: false, cart: "off", cartScope: "public:test" },
  product: {
    ...card(3, { hasVariants: true, priceTo: "1800.00", customizable: true }),
    images: [],
    variantAxis: "Talle",
    variants: [
      { id: "v1", name: "S", price: "1200.00", available: true },
      { id: "v2", name: "L", price: "1800.00", available: false },
    ],
    modifierGroups: [
      {
        id: "g1",
        name: "Envoltorio",
        description: null,
        multiple: false,
        minSelect: 0,
        maxSelect: 1,
        required: false,
        rule: "Opcional, hasta 1",
        options: [{ id: "o1", name: "Para regalo", priceDelta: "90.00", available: true }],
      },
    ],
  },
});

describe("opciones de diseño = las de la API", () => {
  it("mismas listas cerradas", () => {
    expect([...TYPOGRAPHY_KEYS]).toEqual(apiList("TYPOGRAPHY_KEYS"));
    expect([...HERO_LAYOUTS]).toEqual(apiList("HERO_LAYOUTS"));
    expect([...HERO_ALIGNS]).toEqual(apiList("HERO_ALIGNS"));
    expect([...CARD_STYLES]).toEqual(apiList("CARD_STYLES"));
    expect([...CATALOG_LAYOUTS]).toEqual(apiList("CATALOG_LAYOUTS"));
    expect([...CATALOG_DENSITIES]).toEqual(apiList("CATALOG_DENSITIES"));
    expect([...OPTIONAL_SECTIONS]).toEqual(apiList("OPTIONAL_SECTIONS"));
    expect([...LOCKED_SECTIONS]).toEqual(apiList("LOCKED_SECTIONS"));
    for (const [k, v] of Object.entries(BACKGROUNDS)) expect(apiRules).toContain(`${k}: '${v}'`);
  });

  it("cada tema del registro existe en la API con la misma versión y acceso", () => {
    for (const t of themeEntries()) {
      const at = apiCatalog.indexOf(`key: '${t.key}'`) >= 0 ? apiCatalog.indexOf(`key: '${t.key}'`) : apiCatalog.indexOf(`key: STANDARD_THEME_KEY`);
      expect(at).toBeGreaterThanOrEqual(0);
      const block = apiCatalog.slice(at, apiCatalog.indexOf("migrate:", at));
      expect(block).toContain(`version: ${t.version},`);
      expect(block).toContain(`access: '${t.access}'`);
    }
  });

  it("normalización tolerante y mismos criterios de contraste", () => {
    expect(normalizeSettings({ typography: "Comic", cards: "minimal" })).toEqual({ ...DEFAULT_SETTINGS, cards: "minimal" });
    expect(colorProblem("#777777", "primary", "cream")).toMatch(/no se leería/);
    expect(colorProblem("#fff1a8", "primary", "white")).toMatch(/se confunde/i);
    expect(colorProblem("#1f3a5f", "primary", "sand")).toBeNull();
    expect(colorProblem("rojo", "primary", "cream")).toMatch(/#RRGGBB/);
  });

  it("colores viejos ilegibles se corrigen al mostrarlos; el fondo es el preset elegido", () => {
    for (const bg of Object.values(BACKGROUNDS)) {
      const t = storeTheme({ primary: "#ff9f40", secondary: null }, bg);
      expect(contrast(t.accent, t.onAccent)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.accentInk, bg)).toBeGreaterThanOrEqual(4.5);
      expect(t.background).toBe(bg);
    }
  });
});

describe("borrador en la vista previa", () => {
  const draft = (patch: Partial<DesignDraft> = {}): DesignDraft => ({
    themeKey: "standard",
    settings: { ...DEFAULT_SETTINGS, cards: "editorial", sections: { ...DEFAULT_SETTINGS.sections, contact: false } },
    identity: { name: "  ", description: "Nueva descripción", primaryColor: "#123456", secondaryColor: "nope", coverImageUrl: "data:image/png;base64,AAAA" },
    featuredIds: ["p3", "no-existe", "p1"],
    ...patch,
  });

  it("aplica cambios sin guardar con las mismas reglas: destacados solo de la tienda, colores y portada seguros", () => {
    const d = applyDraft(data(), draft());
    expect(d.featured.map((p) => p.id)).toEqual(["p3", "p1"]);
    expect(d.store.name).toBe("Almacén Norte"); // vacío = el nombre efectivo
    expect(d.store.colors).toEqual({ primary: "#123456", secondary: null });
    expect(d.store.cover).toEqual({ url: "data:image/png;base64,AAAA" });
    expect(d.design.settings.cards).toBe("editorial");
    expect(applyDraft(data(), draft({ identity: { ...draft().identity, coverImageUrl: "https://evil.test/x.png" } })).store.cover).toBeNull();
    expect(applyDraftToProduct(product(), draft()).design.settings.sections.contact).toBe(false);
  });

  it("solo acepta mensajes con la forma esperada", () => {
    expect(isDraftMessage({ type: DRAFT_MESSAGE, draft: draft() })).toBe(true);
    expect(isDraftMessage({ type: "otro", draft: draft() })).toBe(false);
    expect(isDraftMessage({ type: DRAFT_MESSAGE, draft: { themeKey: 1 } })).toBe(false);
    expect(isDraftMessage("hola")).toBe(false);
  });
});

describe("temas y opciones en el render", () => {
  const links = publicLinks("tienda", true);
  const html = (settings: ThemeSettings, patch: Partial<StorefrontData> = {}, key = "standard") => {
    const d = data(settings, patch);
    d.design.theme.key = key;
    const theme = getStorefrontTheme(key);
    return renderToStaticMarkup(<theme.Home data={d} links={links} />);
  };

  it("todas las combinaciones de portada, tarjetas, catálogo y tema renderizan sin errores", () => {
    for (const key of ["standard", "atelier"]) {
      for (const layout of HERO_LAYOUTS)
        for (const cards of CARD_STYLES)
          for (const catalog of CATALOG_LAYOUTS) {
            const out = html({ ...DEFAULT_SETTINGS, hero: { layout, align: "center" }, cards, catalog: { layout: catalog, density: "compact" } }, {}, key);
            expect(out).toContain("Almacén Norte");
            expect(out).toContain("Producto 1");
            expect(out).not.toMatch(/<button[^>]*>[^<]*(Comprar|Agregar)/);
          }
      const theme = getStorefrontTheme(key);
      const detail = renderToStaticMarkup(<theme.Product data={product(DEFAULT_SETTINGS, key)} links={links} />);
      expect(detail).toContain("Talle");
      expect(detail).toContain("Para regalo");
      expect(detail).toMatch(/value="v2"[^>]*disabled|disabled[^>]*value="v2"/);
      expect(detail).toContain("van a estar disponibles muy pronto");
    }
  });

  it("destacados en su orden; sin destacados no hay sección", () => {
    const withFeatured = html(DEFAULT_SETTINGS, { featured: [card(3), card(2, { available: false })] });
    expect(withFeatured).toContain('id="destacados"');
    expect(withFeatured.indexOf('href="/p/producto-3"')).toBeLessThan(withFeatured.indexOf('href="/p/producto-2"'));
    expect(html(DEFAULT_SETTINGS)).not.toContain('id="destacados"');
    expect(html({ ...DEFAULT_SETTINGS, sections: { ...DEFAULT_SETTINGS.sections, featured: false } }, { featured: [card(1)] })).not.toContain('id="destacados"');
  });

  it("secciones ocultas, pero horarios y condiciones de compra siempre visibles", () => {
    const hidden = html({
      ...DEFAULT_SETTINGS,
      sections: { hero: false, featured: false, categories: false, about: false, contact: false },
    });
    expect(hidden).not.toContain("sf-cover-fallback");
    expect(hidden).not.toContain("Objetos de diseño");
    expect(hidden).not.toContain("hola@almacen.test");
    expect(hidden).not.toContain('aria-label="Categorías"');
    expect(hidden).toContain("Almacén Norte");
    expect(hidden).toContain("Horarios");
    expect(hidden).toContain("Retiro en el local");
    expect(hidden).toContain("Cambios dentro de los 7 días.");
  });

  it("tipografía y fondo llegan como variables de preset (nada libre)", () => {
    const out = html({ ...DEFAULT_SETTINGS, typography: "elegant", background: "sand" });
    expect(out).toContain("--sf-font-display:var(--sf-f-elegant-d)");
    expect(out).toContain("--sf-bg:#f6f1e9");
  });

  it("la vista previa usa los mismos temas", () => {
    const theme = getStorefrontTheme("atelier");
    const out = renderToStaticMarkup(
      <theme.Home
        data={data(DEFAULT_SETTINGS, {
          mode: "preview",
          preview: { status: "CONFIGURED_UNPUBLISHED", published: false, publicHost: null, hiddenProducts: { draft: 0, inactive: 0 } },
        })}
        links={previewLinks()}
      />,
    );
    expect(out).toContain("Vista previa · Tu tienda todavía no está publicada");
  });
});
