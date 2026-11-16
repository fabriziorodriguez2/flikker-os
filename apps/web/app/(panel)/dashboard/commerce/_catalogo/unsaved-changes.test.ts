jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));

import { internalDestination } from "./unsaved-changes";

const here = new URL("http://localhost:3100/dashboard/commerce/diseno") as unknown as Location;
const go = (href: string | null, opts: Parameters<typeof click>[1] = {}) => internalDestination(click(href, opts), here);

function click(
  href: string | null,
  opts: { target?: string; download?: boolean; button?: number; meta?: boolean; prevented?: boolean } = {},
) {
  const anchor = href
    ? {
        href: new URL(href, "http://localhost:3100").href,
        target: opts.target ?? "",
        hasAttribute: (name: string) => name === "download" && Boolean(opts.download),
      }
    : null;
  return {
    defaultPrevented: Boolean(opts.prevented),
    button: opts.button ?? 0,
    metaKey: Boolean(opts.meta),
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: { closest: () => anchor },
  } as unknown as MouseEvent;
}

describe("aviso de cambios sin guardar al navegar en el panel", () => {
  it("frena los enlaces a otra sección del panel", () => {
    expect(go("/dashboard/commerce/productos")).toBe("/dashboard/commerce/productos");
    expect(go("/dashboard?tab=1#x")).toBe("/dashboard?tab=1#x");
  });

  it("deja pasar lo que no sale de la página o no es navegación en la misma pestaña", () => {
    expect(go(null)).toBeNull(); // no es un enlace
    expect(go("/dashboard/commerce/diseno#preview")).toBeNull(); // ancla
    expect(go("/dashboard/commerce/productos", { target: "_blank" })).toBeNull();
    expect(go("/dashboard/commerce/productos", { download: true })).toBeNull();
    expect(go("/dashboard/commerce/productos", { meta: true })).toBeNull();
    expect(go("/dashboard/commerce/productos", { button: 1 })).toBeNull();
    expect(go("/dashboard/commerce/productos", { prevented: true })).toBeNull();
    // Otro sitio: lo cubre el aviso del navegador (beforeunload).
    expect(go("https://flikker.uy/ayuda")).toBeNull();
  });
});
