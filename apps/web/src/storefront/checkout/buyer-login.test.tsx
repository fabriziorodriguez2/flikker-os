import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BuyerLogin, connectNotice, localPhone, type BuyerProfile } from "./buyer-login";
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

  it("C5.3: con la conexión disponible, 'Continuar con Mi Flikker' (navegación al servidor de la tienda) y el código como alternativa", () => {
    const html = render({ status: "guest", methods: { otp: true, connect: true } });
    expect(html).toContain('href="/cuenta/conectar?volver=checkout"');
    expect(html).toContain("Continuar con Mi Flikker");
    expect(html).toContain("Ingresar con un código");
    expect(html).toContain("también podés seguir como invitado");
    const onlyConnect = render({ status: "guest", methods: { otp: false, connect: true } });
    expect(onlyConnect).toContain("Continuar con Mi Flikker");
    expect(onlyConnect).not.toContain("Ingresar con un código");
    const onlyOtp = render({ status: "guest", methods: { otp: true, connect: false } });
    expect(onlyOtp).not.toContain("/cuenta/conectar");
    expect(onlyOtp).toContain("Ingresar con Mi Flikker");
  });

  it("C5.3: aviso al volver (cancelado / error) sin datos de autorización; valores desconocidos se ignoran", () => {
    expect(connectNotice("cancelado")).toBe("cancelado");
    expect(connectNotice("code=abc")).toBeNull();
    const html = renderToStaticMarkup(
      <BuyerLogin buyerApi="/api/storefront/cafe/buyer" storeName="Café" onlineStamps session={session({ status: "guest" })} onIdentified={() => undefined} onLoggedOut={() => undefined} notice="cancelado" />,
    );
    expect(html).toContain("Cancelaste la conexión con Mi Flikker");
    expect(html).toContain('role="status"');
  });
});
