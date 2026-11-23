import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BuyerLogin, localPhone, type BuyerProfile } from "./buyer-login";
import { filterStoreCookies } from "../store-cookies";

const session = (state: Parameters<typeof BuyerLogin>[0]["session"]["state"]) => ({ state, setState: () => undefined });
const render = (state: Parameters<typeof BuyerLogin>[0]["session"]["state"], onlineStamps = true) =>
  renderToStaticMarkup(
    <BuyerLogin buyerApi="/api/storefront/cafe/buyer" storeName="Café" onlineStamps={onlineStamps} session={session(state)} onIdentified={() => undefined} onLoggedOut={() => undefined} />,
  );
const buyer: BuyerProfile = { phoneE164: "+59899123456", phoneMasked: "+598 9•• ••• 456", name: "Ana", email: null };

describe("C5.2 — Ingresar con Mi Flikker en la tienda", () => {
  it("invitado: botón opcional y la opción de seguir como invitado está explicada", () => {
    const html = render({ status: "guest" });
    expect(html).toContain("Ingresar con Mi Flikker");
    expect(html).toContain("suma un sello en Café");
    expect(html).toContain("también podés seguir como invitado");
    expect(html).not.toContain("<input");
  });

  it("identificado: nombre y celular enmascarado, cerrar sesión; sin sellos, no promete sellos", () => {
    const html = render({ status: "identified", buyer }, false);
    expect(html).toContain("Ingresaste con Mi Flikker");
    expect(html).toContain("Ana · +598 9•• ••• 456");
    expect(html).toContain("Cerrar sesión");
    expect(html).not.toContain("sello");
    expect(html).toContain("Podés cambiar abajo los datos de contacto");
  });

  it("no disponible: no muestra nada (la tienda sigue como invitado)", () => {
    expect(render({ status: "unavailable" })).toBe("");
  });

  it("celular local para el formulario", () => {
    expect(localPhone("+59899123456")).toBe("099123456");
  });

  it("filtro de cookies de la tienda: solo flk_store_session válida y única", () => {
    const t = "a".repeat(43);
    expect(filterStoreCookies(`flk_account=${t}; flk_store_session=${t}`)).toBe(`flk_store_session=${t}`);
    expect(filterStoreCookies(`flk_store_session=${t}; flk_store_session=${t}`)).toBeNull();
    expect(filterStoreCookies(null)).toBeNull();
  });
});
