import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PlacedOrder, StorefrontStore } from "../contract";
import { publicLinks } from "../links";
import { OrderPlaced } from "./checkout-view";
import { receiptText } from "./order-receipt";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => "/checkout",
  useSearchParams: () => new URLSearchParams(),
}));

const ORDER: PlacedOrder = {
  id: "9b2f0c3e-1111-4111-8111-111111111111",
  number: 12,
  status: "PENDING_ACCEPTANCE",
  paymentStatus: "PENDING",
  paymentMethod: "CASH_ON_PICKUP",
  fulfillment: "PICKUP",
  total: "640.00",
  currency: "UYU",
  placedAt: "2026-11-16T15:00:00.000Z",
  estimatedReadyAt: null,
  test: false,
  trackingToken: "T".repeat(43),
};
const STORE = {
  name: "Café La Esquina",
  timezone: "America/Montevideo",
  currency: "UYU",
  contact: { phone: "+598 2900 1234", email: null },
} as StorefrontStore;

describe("C3.5 — comprobante del pedido (compradores sin email)", () => {
  it("el texto tiene número, total, pago, el enlace privado y cómo recuperarlo de forma asistida", () => {
    const text = receiptText({
      order: ORDER,
      storeName: STORE.name,
      storePhone: "+598 2900 1234",
      timeZone: "America/Montevideo",
      trackingUrl: "https://cafe.flikker.app/pedido/" + "T".repeat(43),
    });
    expect(text).toContain("Pedido: #12");
    expect(text).toMatch(/Total: \$\s640/);
    expect(text).toContain("Efectivo al retirar");
    expect(text).toContain("Retiro en el local");
    expect(text).toContain("https://cafe.flikker.app/pedido/" + "T".repeat(43));
    expect(text).toContain("no lo compartas");
    expect(text).toContain("+598 2900 1234");
    expect(text).toContain("verifica que el pedido sea tuyo");
    expect(text).not.toContain("PRUEBA");
  });

  it("pedido de prueba y sin enlace: lo dice, sin inventar un enlace", () => {
    const text = receiptText({ order: { ...ORDER, test: true }, storeName: "X", storePhone: null, trackingUrl: null });
    expect(text).toContain("PEDIDO DE PRUEBA");
    expect(text).toContain("no estaba disponible");
    expect(text).not.toContain("http");
    expect(text).not.toContain("Teléfono del comercio");
  });

  it("la confirmación muestra el comprobante con copiar, descargar e imprimir", () => {
    const html = renderToStaticMarkup(<OrderPlaced order={ORDER} store={STORE} links={publicLinks("cafe", true)} />);
    expect(html).toContain("Tu comprobante");
    expect(html).toContain("Copiar enlace");
    expect(html).toContain("Descargar comprobante");
    expect(html).toContain("Imprimir");
    expect(html).toContain("Seguir mi pedido");
    expect(html).toContain("+598 2900 1234");
  });

  it("sin enlace de seguimiento (servicio apagado): no hay botón de seguir ni enlace roto", () => {
    const html = renderToStaticMarkup(
      <OrderPlaced order={{ ...ORDER, trackingToken: null }} store={STORE} links={publicLinks("cafe", true)} />,
    );
    expect(html).not.toContain("Seguir mi pedido");
    expect(html).not.toContain("Copiar enlace");
    expect(html).not.toContain("/pedido/");
    expect(html).toContain("no está disponible en este momento");
    expect(html).toContain("Descargar comprobante");
  });
});
