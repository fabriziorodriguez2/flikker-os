import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TrackingView } from "../contract";
import { trackApi, trackHref } from "../contract";
import { previewLinks, publicLinks } from "../links";
import { Steps } from "./tracking-view";
import WithdrawalView from "./withdrawal-view";
import { availableRequests, etaText, nextPollMs } from "./tracking-model";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => "/pedido/x",
  useSearchParams: () => new URLSearchParams(),
}));

function view(patch: Partial<TrackingView> = {}): TrackingView {
  return {
    version: 3,
    updatedAt: "2026-11-16T15:05:00.000Z",
    serverTime: "2026-11-16T15:06:00.000Z",
    test: false,
    number: 12,
    placedAt: "2026-11-16T15:00:00.000Z",
    status: { title: "Lo están preparando", detail: "Tu pedido está en preparación." },
    state: "IN_PROGRESS",
    fulfillment: "PICKUP",
    steps: [
      { key: "PLACED", label: "Recibido", state: "done", at: "2026-11-16T15:00:00.000Z" },
      { key: "ACCEPTED", label: "Aceptado", state: "done", at: "2026-11-16T15:02:00.000Z" },
      { key: "PREPARING", label: "En preparación", state: "done", at: "2026-11-16T15:03:00.000Z" },
      { key: "READY_FOR_PICKUP", label: "Listo para retirar", state: "current", at: null },
      { key: "PICKED_UP", label: "Retirado", state: "todo", at: null },
    ],
    estimatedReadyAt: "2026-11-16T15:20:00.000Z",
    eta: null,
    store: { name: "Café La Esquina", phone: "+59829001234", email: null, address: "Av. Brasil 2500", pickupInstructions: null },
    delivery: null,
    items: [{ name: "Medialuna", variant: null, options: [], quantity: 3, total: "165.00" }],
    totals: { subtotal: "165.00", deliveryFee: "0.00", total: "165.00", currency: "UYU" },
    payment: { status: "PENDING", title: "Pagás en efectivo al retirar", detail: "Todavía no se cobró nada.", amount: "165.00" },
    requests: [],
    actions: { cancel: false, requestCancellation: true, requestReturn: false, reportDeliveryIssue: false, withdraw: true },
    withdrawal: { summary: "Tenés 5 días hábiles…", deadline: null, outOfTerm: false, buttonRequired: false },
    ...patch,
  };
}

describe("C3.4 — seguimiento del comprador", () => {
  it("los pasos marcan lo hecho y el próximo, con hora y texto para lectores de pantalla", () => {
    const html = renderToStaticMarkup(<Steps view={view()} timeZone="America/Montevideo" />);
    expect(html).toContain('aria-label="Avance del pedido"');
    expect(html).toMatch(/aria-current="step"[^>]*>.*Listo para retirar/);
    expect(html).toContain("12:03");
    expect(html).toContain("(próximo paso)");
    expect((html.match(/\(hecho\)/g) ?? []).length).toBe(3);
  });

  it("solo ofrece las solicitudes que el servidor habilita", () => {
    expect(availableRequests(view())).toEqual(["CANCELLATION", "WITHDRAWAL"]);
    expect(
      availableRequests(view({ actions: { cancel: true, requestCancellation: false, requestReturn: false, reportDeliveryIssue: false, withdraw: false } })),
    ).toEqual([]);
    expect(
      availableRequests(view({ actions: { cancel: false, requestCancellation: false, requestReturn: true, reportDeliveryIssue: true, withdraw: true } })),
    ).toEqual(["DELIVERY_ISSUE", "RETURN", "WITHDRAWAL"]);
  });

  it("se actualiza sola: más seguido mientras está en curso, con espera creciente si falla la conexión", () => {
    expect(nextPollMs("IN_PROGRESS", 0)).toBe(10_000);
    expect(nextPollMs("DONE", 0)).toBe(60_000);
    expect([1, 2, 3, 6, 10].map((n) => nextPollMs("IN_PROGRESS", n))).toEqual([5_000, 10_000, 20_000, 120_000, 120_000]);
  });

  it("tiempo estimado en lenguaje simple; nada si ya terminó", () => {
    expect(etaText(view(), "America/Montevideo")).toBe("Estimado para retirar: 12:20");
    expect(etaText(view({ fulfillment: "DELIVERY", eta: { min: 30, max: 45 } }))).toBe("Demora estimada de entrega: 30 a 45 min");
    expect(etaText(view({ state: "DONE" }))).toBeNull();
  });

  it("botón de arrepentimiento: pide número y contacto, sin cuenta ni motivo obligatorio", () => {
    const html = renderToStaticMarkup(<WithdrawalView links={publicLinks("cafe", true)} storeName="Café La Esquina" preview={false} />);
    expect(html).toContain("Botón de arrepentimiento");
    expect(html).toContain("Número de pedido");
    expect(html).toContain("Celular o email con que compraste");
    expect(html).toContain("Mensaje (opcional)");
    expect(html).toContain("10 días corridos (Ley 20.531, art. 108)");
    expect(html).not.toContain("Vista previa");
  });

  it("el seguimiento usa el token en la ruta de la tienda; la vista previa, la del panel", () => {
    const token = "a".repeat(43);
    expect(trackHref(publicLinks("cafe", true), token)).toBe(`/pedido/${token}`);
    expect(trackHref(publicLinks("cafe", false), token)).toBe(`/tienda/cafe/pedido/${token}`);
    expect(trackApi(publicLinks("cafe", true), token)).toBe(`/api/storefront/cafe/orders/${token}`);
    expect(trackHref(previewLinks(), token)).toBe(`/vista-previa-tienda/pedido/${token}`);
    expect(trackApi(previewLinks(), token)).toBe(`/api/proxy/commerce/storefront/preview/orders/${token}`);
    expect(previewLinks().recoverApi).toBeNull();
    expect(publicLinks("cafe", true).withdrawal).toBe("/arrepentimiento");
  });
});

describe("C3.5 — recuperar el enlace", () => {
  it("pide número y teléfono o email, sin prometer verificación por SMS", () => {
    const { RecoverForm } = jest.requireActual("./tracking-view") as typeof import("./tracking-view");
    const html = renderToStaticMarkup(<RecoverForm endpoint="/api/storefront/cafe/orders/recover" />);
    expect(html).toContain("Recuperar mi enlace");
    expect(html).toContain("Número de pedido");
    expect(html).toContain("Teléfono o email que usaste al comprar");
    expect(html).not.toMatch(/SMS|código/i);
  });
});
