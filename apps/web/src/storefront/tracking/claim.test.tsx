import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ClaimBox, { stampText, type ClaimView } from "./claim-box";

const render = (view: ClaimView) =>
  renderToStaticMarkup(<ClaimBox endpoint="/api/storefront/cafe/orders/T" storeName="Café" orderNumber={12} initialView={view} />);

describe("C5.4 — Sumá esta compra a Mi Flikker (seguimiento)", () => {
  it("disponible: explica, no promete el sello y no muestra el celular completo", () => {
    const html = render({ state: "AVAILABLE", phone: "+598 9•• ••• 456", completed: false, windowDays: 30 });
    expect(html).toContain("Sumá esta compra a Mi Flikker");
    expect(html).toContain("Si cumple las condiciones del comercio, va a sumar un sello cuando se complete");
    expect(html).toContain("Sumar a Mi Flikker");
    expect(html).not.toMatch(/\+598\s?9\d{7}/);
  });

  it("ya vinculada: lo dice sin revelar a quién; con el sello acreditado", () => {
    const html = render({ state: "LINKED", stamp: { status: "CREDITED", reason: "ELIGIBLE" } });
    expect(html).toContain("Esta compra ya está en Mi Flikker");
    expect(html).toContain("Sumaste un sello en Café");
    expect(html).not.toContain("Sumar a Mi Flikker");
  });

  it("plazo vencido y compras sin comprador verificable: alternativa segura, sin formulario", () => {
    expect(render({ state: "EXPIRED" })).toContain("Pasó el plazo de 30 días");
    const gift = render({ state: "NOT_ELIGIBLE", reason: "NO_PURCHASER_PHONE" });
    expect(gift).toContain("para otra persona sin dejar un celular propio");
    expect(gift).toContain("escribile al comercio con tu número de pedido (#12)");
    expect(gift).not.toContain("<button");
    expect(render({ state: "NOT_ELIGIBLE", reason: "LEGACY" })).toContain("antes de que pudiéramos registrar quién compra");
  });

  it("cancelado o no disponible: no se muestra nada", () => {
    expect(render({ state: "NOT_ELIGIBLE", reason: "CLOSED" })).toBe("");
    expect(render({ state: "UNAVAILABLE" })).toBe("");
  });

  it("sello: nunca se promete lo que no corresponde", () => {
    expect(stampText({ status: "PENDING", reason: "NOT_COMPLETED" }, "Café").title).toBe("Compra vinculada, pendiente de completarse");
    expect(stampText({ status: "NOT_ELIGIBLE", reason: "BELOW_MINIMUM" }, "Café")).toEqual({
      title: "Esta compra no suma sello",
      detail: "Motivo: no llega al monto mínimo del comercio para sumar sellos.",
    });
    expect(stampText({ status: "NOT_ELIGIBLE", reason: "REFUNDED_BEFORE_CREDIT" }, "Café").detail).toContain("se devolvió");
    expect(stampText({ status: "REVERSED", reason: "FULL_REFUND" }, "Café").title).toBe("Esta compra ya no suma sello");
  });
});
