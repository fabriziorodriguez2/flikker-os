import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ConnectClient from "./connect-client";

jest.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }), useSearchParams: () => new URLSearchParams() }));

const request = { tienda: "cafelaesquina", state: "S".repeat(43), challenge: "c".repeat(43) };
const view = {
  store: { name: "Café La Esquina", subdomain: "cafelaesquina" },
  account: { phoneMasked: "+598 9•• ••• 988", firstName: "Ana" },
  alreadyConnected: false,
};

describe("C5.3 — /mi-flikker/conectar (pantalla)", () => {
  it("consentimiento: comercio, identidad enmascarada, qué comparte, sin promociones, confirmar y cancelar", () => {
    const html = renderToStaticMarkup(<ConnectClient kind="consent" request={request} view={view} />);
    expect(html).toContain("Café La Esquina quiere reconocerte");
    expect(html).toContain("Ana · +598 9•• ••• 988");
    expect(html).toContain("reconocerte en tus compras");
    expect(html).toContain("No ve tus otros lugares");
    expect(html).toContain("no te suscribe a promociones");
    expect(html).toContain('action="/api/mi-flikker/conectar"');
    expect(html).toContain('method="post"');
    expect(html).toContain("Continuar en Café La Esquina");
    expect(html).toContain('value="cancelar"');
    // Solo viajan state y challenge (públicos); nada de códigos ni URLs de vuelta.
    expect(html).not.toMatch(/redirect|cuenta\/vuelta|code=/i);
  });

  it("enlace inválido o tienda no disponible: mensaje claro, sin formulario", () => {
    const invalid = renderToStaticMarkup(<ConnectClient kind="invalid" request={request} />);
    expect(invalid).toContain("no es válido");
    expect(invalid).not.toContain("<form");
    expect(renderToStaticMarkup(<ConnectClient kind="unavailable" request={request} />)).toContain("no está disponible");
  });

  it("sin sesión: el ingreso existente de Mi Flikker con el contexto de la tienda", () => {
    const html = renderToStaticMarkup(<ConnectClient kind="login" request={request} />);
    expect(html).toContain("Una tienda te pidió continuar con Mi Flikker");
    expect(html).toContain("Enviar código");
  });

  it("aviso de error o límite", () => {
    expect(renderToStaticMarkup(<ConnectClient kind="consent" request={request} view={view} notice="limite" />)).toContain("muchos intentos");
  });
});
