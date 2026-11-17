import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MercadoPagoCard } from "./payments-client";
import {
  callbackOutcome,
  environmentLabel,
  errorText,
  parseCallback,
  RESULT_CODES,
  STATUS_COPY,
  unavailableText,
  type MpAccountView,
  type MpStatus,
} from "./mercadopago-model";

const base: MpAccountView = {
  available: true,
  unavailableReason: null,
  mode: "SIMULATED",
  environment: "TEST",
  status: "NOT_CONNECTED",
  account: null,
  connectedAt: null,
  expiresAt: null,
  lastError: null,
  checkoutEnabled: false,
  oauthVerified: false,
};
const render = (view: MpAccountView) =>
  renderToStaticMarkup(<MercadoPagoCard view={view} busy={null} onConnect={() => undefined} onAskDisconnect={() => undefined} />);

describe("C4.1 — Commerce → Pagos → Mercado Pago", () => {
  it("cada estado tiene etiqueta, texto y acción coherentes", () => {
    const statuses: MpStatus[] = ["NOT_CONNECTED", "CONNECTING", "CONNECTED", "EXPIRED", "REAUTH_REQUIRED", "DISCONNECTED"];
    expect(statuses.map((s) => STATUS_COPY[s].label)).toEqual([
      "No conectado",
      "Conectando",
      "Conectado",
      "Credenciales vencidas",
      "Requiere reconexión",
      "Desconectado",
    ]);
    expect(STATUS_COPY.CONNECTED).toMatchObject({ action: null, canDisconnect: true });
    expect(STATUS_COPY.REAUTH_REQUIRED).toMatchObject({ action: "reconnect", canDisconnect: true, tone: "danger" });
    expect(STATUS_COPY.NOT_CONNECTED.text).toMatch(/directo en tu cuenta/);
  });

  it("no conectado: botón para conectar y aviso de que nunca se piden tokens; sin desconectar", () => {
    const html = render(base);
    expect(html).toContain("Conectar Mercado Pago");
    expect(html).not.toContain("Desconectar");
    expect(html).toContain("nunca te pide tu contraseña, tu Access Token ni tu Client Secret");
    expect(html).toContain("Pruebas");
    expect(html).toContain("Simulado");
    expect(html).toContain("próximamente");
    expect(html).not.toMatch(/<input/);
  });

  it("conectado: muestra la cuenta (email enmascarado) y permite desconectar", () => {
    const html = render({
      ...base,
      status: "CONNECTED",
      account: { mpUserId: "123456", nickname: "PANADERIA_SOL", emailMasked: "p••••@gmail.com", siteId: "MLU" },
      connectedAt: "2026-11-17T15:00:00.000Z",
    });
    expect(html).toContain("PANADERIA_SOL");
    expect(html).toContain("p••••@gmail.com");
    expect(html).toContain("123456");
    expect(html).toContain("Desconectar");
    expect(html).not.toContain("Conectar Mercado Pago");
  });

  it("requiere reconexión: muestra el motivo y el botón para volver a conectar", () => {
    const html = render({ ...base, status: "REAUTH_REQUIRED", account: { mpUserId: "9", nickname: null, emailMasked: null, siteId: null }, lastError: { code: "APP_UNLINKED", at: "2026-11-17T15:00:00.000Z" } });
    expect(html).toContain("Volver a conectar");
    expect(html).toContain(errorText("APP_UNLINKED"));
    expect(html).toContain("Usuario 9");
  });

  it("no disponible: sin botones y con el efectivo como alternativa", () => {
    const html = render({ ...base, available: false, unavailableReason: "DISABLED", mode: null });
    expect(html).toContain("No disponible");
    expect(html).not.toContain("Conectar Mercado Pago");
    expect(html).toContain(unavailableText("DISABLED"));
    expect(unavailableText("DISABLED")).toMatch(/efectivo/);
  });

  it("entornos diferenciados", () => {
    expect(environmentLabel("TEST").label).toBe("Pruebas");
    expect(environmentLabel("PRODUCTION").label).toBe("Producción");
    expect(render({ ...base, environment: "PRODUCTION", mode: "LIVE" })).toContain("Producción");
  });

  it("vuelta del OAuth: exige state y code o error", () => {
    expect(parseCallback(new URLSearchParams("code=TG-1&state=abc"))).toEqual({ state: "abc", code: "TG-1" });
    expect(parseCallback(new URLSearchParams("error=access_denied&state=abc"))).toEqual({ state: "abc", error: "access_denied" });
    expect(parseCallback(new URLSearchParams("code=TG-1"))).toBeNull();
    expect(parseCallback(new URLSearchParams("state=abc"))).toBeNull();
    expect(callbackOutcome("CONNECTED").kind).toBe("connected");
    expect(callbackOutcome("RECONNECTED").title).toBe("Cuenta reconectada");
    expect(callbackOutcome("DENIED").kind).toBe("denied");
    expect(callbackOutcome("ACCOUNT_LINKED_ELSEWHERE").text).toMatch(/otro negocio/);
    expect(callbackOutcome("STATE_REUSED").text).toMatch(/ya se usó/);
    // Lo que no está en la lista cerrada nunca se muestra tal cual.
    expect(callbackOutcome("<script>alert(1)</script>")).toEqual(callbackOutcome("ERROR"));
    expect(RESULT_CODES.has("TG-123")).toBe(false);
  });
});
