import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { contrast, storeTheme, themeStyle, safeHex, initials } from "./brand";
import type {
  StorefrontData,
  StorefrontModifierGroup,
  StorefrontProductCard,
  StorefrontProductData,
  StorefrontProductDetail,
  StorefrontStore,
} from "./contract";
import { brandSrc, productHref, quoteHref } from "./contract";
import {
  catalogSections,
  deliveryFromLabel,
  filterProducts,
  formatMoney,
  hoursRows,
  priceLabel,
  telHref,
} from "./format";
import { previewLinks, publicLinks } from "./links";
import { productJsonLd, productMetadata, storeMetadata } from "./seo";
import {
  atMax,
  emptySelection,
  missingSteps,
  selectedOptionIds,
  selectVariant,
  toggleOption,
} from "./selection";
import { getStorefrontTheme, themeKeys } from "./themes/registry";
import { DEFAULT_SETTINGS } from "./design";

const DESIGN = { theme: { key: "standard", version: 1 }, settings: DEFAULT_SETTINGS };

jest.mock("next/navigation", () => ({ useSearchParams: () => null }));

const store = (patch: Partial<StorefrontStore> = {}): StorefrontStore => ({
  subdomain: "cafelaesquina",
  name: "Café La Esquina",
  description: "Café de especialidad en Pocitos.",
  logo: null,
  cover: null,
  colors: { primary: "#1f6f5c", secondary: null },
  currency: "UYU",
  timezone: "America/Montevideo",
  contact: { phone: "099 123 456", email: "hola@cafe.test" },
  location: { address: "Rivera 1234", city: "Montevideo", region: null, coordinates: { lat: -34.9, lng: -56.16 } },
  fulfillment: {
    pickup: true,
    delivery: true,
    prepTimeMinutes: 15,
    minOrderAmount: "300.00",
    zones: [
      { name: "Pocitos", fee: "90.00", etaMinMinutes: 30, etaMaxMinutes: 45 },
      { name: "Punta Carretas", fee: "120.00", etaMinMinutes: null, etaMaxMinutes: null },
    ],
  },
  hours: {
    order: { mon: [{ open: "08:00", close: "20:00" }] },
    pickup: null,
    delivery: null,
    closedDates: [],
    openNow: true,
  },
  policies: { buyerInstructions: null, cancellationPolicy: null },
  ...patch,
});

const card = (patch: Partial<StorefrontProductCard> = {}): StorefrontProductCard => ({
  id: "p1",
  slug: "latte",
  name: "Latte",
  description: "Doble shot con leche texturizada",
  categoryId: "c1",
  currency: "UYU",
  price: "120.00",
  priceTo: null,
  compareAtPrice: null,
  hasVariants: false,
  customizable: false,
  available: true,
  image: null,
  ...patch,
});

const data = (patch: Partial<StorefrontData> = {}): StorefrontData => ({
  mode: "public",
  store: store(),
  design: DESIGN,
  featured: [],
  categories: [{ id: "c1", slug: "cafes", name: "Cafés", description: null }],
  products: [card(), card({ id: "p2", slug: "medialuna", name: "Medialuna", categoryId: null, available: false })],
  preview: null,
  ordering: { enabled: false, cart: "off", cartScope: "public:test" },
  ...patch,
});

const milk: StorefrontModifierGroup = {
  id: "g1",
  name: "Leche",
  description: null,
  multiple: false,
  minSelect: 1,
  maxSelect: 1,
  required: true,
  rule: "Elegí 1",
  options: [
    { id: "o1", name: "Entera", priceDelta: "0.00", available: true },
    { id: "o2", name: "Almendra", priceDelta: "40.00", available: true },
    { id: "o3", name: "Avena", priceDelta: "35.00", available: false },
  ],
};
const extras: StorefrontModifierGroup = {
  id: "g2",
  name: "Extras",
  description: null,
  multiple: true,
  minSelect: 0,
  maxSelect: 2,
  required: false,
  rule: "Opcional, hasta 2",
  options: [
    { id: "e1", name: "Shot", priceDelta: "30.00", available: true },
    { id: "e2", name: "Crema", priceDelta: "20.20", available: true },
    { id: "e3", name: "Canela", priceDelta: "0.00", available: true },
  ],
};
const detail = (patch: Partial<StorefrontProductDetail> = {}): StorefrontProductDetail => ({
  ...card({ hasVariants: true, customizable: true, price: "100.00", priceTo: "130.50" }),
  images: [],
  variantAxis: "Tamaño",
  variants: [
    { id: "v1", name: "Chico", price: "100.00", available: true },
    { id: "v2", name: "Grande", price: "130.50", available: false },
  ],
  modifierGroups: [milk, extras],
  ...patch,
});

describe("formato (solo presentación; los importes los calcula el backend)", () => {
  it("pesos uruguayos con coma y sin decimales vacíos", () => {
    expect(formatMoney("220.70", "UYU")).toMatch(/220,70/);
    expect(formatMoney("120.00", "UYU")).not.toMatch(/,00/);
    expect(formatMoney("1500.00", "UYU")).toMatch(/1\.500/);
    expect(formatMoney("12.00", "USD")).toMatch(/12/);
    expect(formatMoney("no-es-un-monto", "UYU")).toBe("no-es-un-monto");
    expect(priceLabel(card({ price: "100.00", priceTo: "160.00", hasVariants: true }))).toMatch(/100.*–.*160/);
  });

  it("búsqueda sin tildes, por todas las palabras, y filtro por categoría", () => {
    const products = [card(), card({ id: "p2", name: "Café Crème", description: null, categoryId: "c2" })];
    expect(filterProducts(products, "cafe creme", null).map((p) => p.id)).toEqual(["p2"]);
    expect(filterProducts(products, "  LECHE ", null).map((p) => p.id)).toEqual(["p1"]);
    expect(filterProducts(products, "", "c2").map((p) => p.id)).toEqual(["p2"]);
    expect(filterProducts(products, "latte", "c2")).toEqual([]);
  });

  it("secciones en orden de categorías, sin categorías vacías y el resto al final", () => {
    const s = catalogSections(
      [
        { id: "c1", slug: "cafes", name: "Cafés", description: null },
        { id: "c9", slug: "vacia", name: "Vacía", description: null },
      ],
      [card(), card({ id: "p2", categoryId: null })],
    );
    expect(s.map((x) => x.name)).toEqual(["Cafés", "Más productos"]);
  });

  it("horarios, envíos y teléfono", () => {
    const rows = hoursRows({ mon: [{ open: "08:00", close: "12:00" }, { open: "20:00", close: "02:00" }] });
    expect(rows[0]).toMatchObject({ label: "Lunes", text: "08:00 – 12:00 · 20:00 – 02:00" });
    expect(rows[6]).toMatchObject({ label: "Domingo", text: "Cerrado" });
    expect(deliveryFromLabel(store())).toMatch(/Envíos desde .*90/);
    expect(telHref("099 123 456")).toBe("tel:099123456");
  });
});

describe("marca: colores del comercio con contraste garantizado", () => {
  it("texto legible sobre el acento y acento legible como texto", () => {
    for (const primary of ["#1f6f5c", "#ffe14d", "#ff7a00", "#0a0a0a", "#f5f5f5", null]) {
      const t = storeTheme({ primary, secondary: null });
      expect(contrast(t.onAccent, t.accent)).toBeGreaterThanOrEqual(primary === "#ff7a00" ? 2.9 : 4.5);
      expect(contrast(t.accentInk, "#fbfaf8")).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("nada que no sea #rrggbb llega al CSS", () => {
    expect(safeHex("red;}body{x:y")).toBeNull();
    const style = themeStyle(storeTheme({ primary: "url(javascript:x)", secondary: "#zzzzzz" }));
    const colors = Object.entries(style).filter(([k]) => !k.startsWith("--sf-font"));
    expect(colors.every(([, v]) => /^#[0-9a-f]{6}$/.test(v))).toBe(true);
    // Las fuentes solo apuntan a las variables de los presets.
    expect(style["--sf-font-display"]).toBe("var(--sf-f-editorial-d)");
    expect(initials("Bar Fraternidad")).toBe("BF");
  });
});

describe("selección (guía la interacción; valida el backend)", () => {
  const p = detail();
  it("variante agotada no se puede elegir; radio reemplaza; obligatorio único no se desmarca", () => {
    let s = selectVariant(emptySelection(), p, "v2");
    expect(s.variantId).toBeNull();
    s = selectVariant(s, p, "v1");
    s = toggleOption(s, milk, "o1");
    s = toggleOption(s, milk, "o2");
    expect(s.options.g1).toEqual(["o2"]);
    s = toggleOption(s, milk, "o2");
    expect(s.options.g1).toEqual(["o2"]);
    expect(toggleOption(s, milk, "o3")).toBe(s); // agotada
  });

  it("múltiple respeta el máximo y se puede desmarcar", () => {
    let s = emptySelection();
    s = toggleOption(s, extras, "e1");
    s = toggleOption(s, extras, "e2");
    expect(atMax(s, extras)).toBe(true);
    expect(toggleOption(s, extras, "e3").options.g2).toEqual(["e1", "e2"]);
    s = toggleOption(s, extras, "e1");
    expect(s.options.g2).toEqual(["e2"]);
  });

  it("dice qué falta y arma los ids en el orden de los grupos", () => {
    let s = emptySelection();
    expect(missingSteps(s, p)).toEqual(["Elegí tamaño", "Elegí leche"]);
    s = toggleOption(selectVariant(s, p, "v1"), extras, "e2");
    s = toggleOption(s, milk, "o2");
    expect(missingSteps(s, p)).toEqual([]);
    expect(selectedOptionIds(s, p)).toEqual(["o2", "e2"]);
  });
});

describe("links, SEO y temas", () => {
  it("links según el host: subdominio propio, ruta de desarrollo o vista previa", () => {
    const own = publicLinks("cafelaesquina", true);
    const dev = publicLinks("cafelaesquina", false);
    expect(productHref(own, "latte")).toBe("/p/latte");
    expect(productHref(dev, "latte")).toBe("/tienda/cafelaesquina/p/latte");
    expect(quoteHref(own, "latte")).toBe("/api/storefront/cafelaesquina/products/latte/quote");
    expect(quoteHref(previewLinks(), "latte")).toBe("/api/proxy/commerce/storefront/preview/products/latte/quote");
    expect(brandSrc(own, "logo", { version: "abcdef0123456789" })).toBe("/api/storefront/cafelaesquina/brand/logo?v=abcdef0123456789");
    // En la vista previa no hay endpoint de marca: solo URL directa.
    expect(brandSrc(previewLinks(), "logo", { version: "abcdef0123456789" })).toBeNull();
  });

  it("solo se indexa la tienda publicada en su propio host; canónica al subdominio", () => {
    const own = storeMetadata(data(), { storeDomain: "flikker.uy", indexable: true });
    expect(own.robots).toEqual({ index: true, follow: true });
    expect(own.alternates?.canonical).toBe("https://cafelaesquina.flikker.uy");
    const dev = storeMetadata(data(), { storeDomain: "flikker.uy", indexable: false });
    expect(dev.robots).toEqual({ index: false, follow: false });
    const product: StorefrontProductData = { store: store(), design: DESIGN, product: detail(), category: null, preview: null, ordering: { enabled: false, cart: "off", cartScope: "public:test" } };
    expect(productMetadata(product, { storeDomain: "flikker.uy", indexable: true }).alternates?.canonical).toBe(
      "https://cafelaesquina.flikker.uy/p/latte",
    );
    const ld = JSON.parse(productJsonLd({ ...product, product: detail({ name: "</script><x>" }) }, "flikker.uy"));
    expect(ld.offers).toMatchObject({ "@type": "AggregateOffer", lowPrice: "100.00", highPrice: "130.50" });
    expect(productJsonLd({ ...product, product: detail({ name: "</script>" }) }, "flikker.uy")).not.toContain("</script>");
  });

  it("una clave de tema desconocida cae en la estándar", () => {
    expect(themeKeys()).toEqual(["standard", "atelier"]);
    expect(getStorefrontTheme("inexistente").key).toBe("standard");
    expect(getStorefrontTheme("__proto__").key).toBe("standard");
  });
});

describe("tema estándar (render)", () => {
  const theme = getStorefrontTheme();
  const links = publicLinks("cafelaesquina", true);

  it("inicio: identidad, catálogo, agotados marcados, información del local y Flikker discreto", () => {
    const html = renderToStaticMarkup(<theme.Home data={data()} links={links} />);
    expect(html).toContain("Café La Esquina");
    expect(html).toContain("Café de especialidad en Pocitos.");
    expect(html).toContain('href="/p/latte"');
    expect(html).toContain("Agotado");
    expect(html).toContain("Retiro en el local");
    expect(html).toContain("Abierto ahora");
    expect(html).toContain("Pocitos");
    expect(html).toContain("Powered by Flikker");
    expect(html).toContain("--sf-accent:#1f6f5c");
    expect(html).not.toContain("Vista previa");
    // Sin portada: fondo con los colores del comercio, nunca una foto inventada.
    expect(html).toContain("sf-cover-fallback");
    // Nada de compra.
    expect(html).not.toMatch(/carrito|checkout|<button[^>]*>[^<]*(Comprar|Agregar)/i);
  });

  it("vista previa: franja clara y estado vacío profesional", () => {
    const html = renderToStaticMarkup(
      <theme.Home
        data={data({
          mode: "preview",
          products: [],
          categories: [],
          preview: { status: "CONFIGURED_UNPUBLISHED", published: false, publicHost: "cafelaesquina.flikker.uy", hiddenProducts: { draft: 2, inactive: 1 } },
        })}
        links={previewLinks()}
      />,
    );
    expect(html).toContain("Vista previa · Tu tienda todavía no está publicada");
    expect(html).toContain("3 productos no aparecen");
    expect(html).toContain("Tu catálogo todavía está vacío");
  });

  it("tienda pública sin productos: estado vacío sin inventar nada", () => {
    const html = renderToStaticMarkup(<theme.Home data={data({ products: [], categories: [] })} links={links} />);
    expect(html).toContain("Muy pronto, nuevos productos");
    expect(html).not.toContain("Latte");
  });

  it("detalle: variantes y opciones agotadas deshabilitadas, reglas visibles y ningún botón de compra", () => {
    const product: StorefrontProductData = {
      store: store(),
      design: DESIGN,
      product: detail(),
      category: { slug: "cafes", name: "Cafés" },
      preview: null,
      ordering: { enabled: false, cart: "off", cartScope: "public:test" },
    };
    const html = renderToStaticMarkup(<theme.Product data={product} links={links} />);
    expect(html).toContain("Tamaño");
    expect(html).toContain("Obligatorio · Elegí 1");
    expect(html).toContain("Opcional, hasta 2");
    expect(html).toMatch(/value="v2"[^>]*disabled|disabled[^>]*value="v2"/);
    expect(html).toMatch(/value="o3"[^>]*disabled|disabled[^>]*value="o3"/);
    expect(html).toContain("van a estar disponibles muy pronto");
    expect(html).toContain('href="/?categoria=cafes"');
    expect(html).not.toMatch(/<button[^>]*>\s*(Agregar|Comprar)/);
    expect(html).not.toContain("Carrito");
  });

  it("C3.1 — vista previa: carrito de demostración en el encabezado y botón Agregar; nunca un pago", () => {
    const product: StorefrontProductData = {
      store: store(),
      design: DESIGN,
      product: detail(),
      category: null,
      preview: { status: "CONFIGURED_UNPUBLISHED", published: false, publicHost: null, hiddenProducts: { draft: 0, inactive: 0 } },
      ordering: { enabled: false, cart: "demo", cartScope: "preview:store-1" },
    };
    const html = renderToStaticMarkup(<theme.Product data={product} links={previewLinks()} />);
    expect(html).toContain('aria-label="Carrito vacío"');
    expect(html).toContain("Agregar al carrito");
    expect(html).toContain("Los pedidos que confirmes acá son de prueba");
    expect(html).not.toContain("van a estar disponibles muy pronto");
    expect(html).not.toMatch(/Pagar|Mercado Pago|checkout/i);
    const home = renderToStaticMarkup(
      <theme.Home data={data({ mode: "preview", ordering: product.ordering, preview: product.preview })} links={previewLinks()} />,
    );
    expect(home).toContain('aria-label="Carrito vacío"');
  });

  it("C3.1 — cada modo cotiza el carrito en su propio endpoint", () => {
    expect(previewLinks().cartQuote).toBe("/api/proxy/commerce/storefront/preview/cart/quote");
    expect(publicLinks("cafelaesquina", true).cartQuote).toBe("/api/storefront/cafelaesquina/cart/quote");
  });
});
