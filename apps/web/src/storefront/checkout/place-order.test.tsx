import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CheckoutQuote, PlacedOrder, StorefrontStore } from "../contract";
import { previewLinks, publicLinks } from "../links";
import { EMPTY_FORM, type CheckoutForm } from "./checkout-form";
import { OrderPlaced, ReviewStep } from "./checkout-view";
import { canConfirm, newIdempotencyKey, placeFailure } from "./place-order";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => "/vista-previa-tienda/checkout",
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock("next/dynamic", () => () => () => null);

const FORM: CheckoutForm = { ...EMPTY_FORM, buyer: { ...EMPTY_FORM.buyer, name: "Ana Pérez", phone: "099 123 456", orderedFor: "SELF" } };

function quote(patch: Partial<CheckoutQuote> = {}): CheckoutQuote {
  return {
    version: 1,
    demo: true,
    canPlaceOrder: true,
    placeOrderLabel: "Confirmar pedido de prueba",
    ready: true,
    quotedAt: "2026-11-16T15:00:00.000Z",
    quoteHash: "a".repeat(64),
    currency: "UYU",
    cart: { demo: true, currency: "UYU", lines: [], subtotal: "640.00", itemCount: 2, valid: true, limits: { maxLines: 30, maxUnits: 200, maxPerLine: 99 } },
    store: {
      name: "Café La Esquina",
      legalName: null,
      published: false,
      address: "Av. Brasil 2500",
      city: "Montevideo",
      region: null,
      phone: null,
      email: null,
      coordinates: null,
      buyerInstructions: null,
      cancellationPolicy: null,
    },
    operation: {
      accepting: true,
      modes: {
        PICKUP: { mode: "PICKUP", enabled: true, open: true, opensAt: null, hoursToday: [], available: true, reason: null },
        DELIVERY: { mode: "DELIVERY", enabled: false, open: false, opensAt: null, hoursToday: [], available: false, reason: null },
      },
    },
    fulfillment: "PICKUP",
    pickup: { address: "Av. Brasil 2500, Montevideo", hoursToday: [], readyInMinutes: 20, instructions: null },
    delivery: null,
    minimum: { amount: null, met: true, missing: null },
    payment: { options: [], selected: "CASH_ON_PICKUP", selectedLabel: "Efectivo al retirar" },
    buyer: { valid: true, errors: [] },
    consent: { version: "v1", whatsapp: "WhatsApp", email: "Email", note: "Nota", whatsappGranted: false, emailGranted: false },
    notes: null,
    totals: { subtotal: "640.00", deliveryFee: "0.00", total: "640.00" },
    warnings: [],
    blockers: [],
    legal: {
      withdrawal: {
        regime: "LEY_17250_ART16",
        days: 5,
        dayKind: "HABILES",
        summary: "Tenés 5 días hábiles para arrepentirte.",
        details: [],
        exceptions: [],
        exceptionsNote: "",
        upcoming: null,
        buttonRequired: false,
        sources: [],
      },
      cancellation: "Podés cancelar sin costo mientras el comercio no haya aceptado tu pedido.",
    },
    loyalty: { offered: false },
    ...patch,
  } as CheckoutQuote;
}

const STORE = { name: "Café La Esquina", timezone: "America/Montevideo", currency: "UYU" } as StorefrontStore;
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
  estimatedReadyAt: "2026-11-16T15:20:00.000Z",
  test: true,
  trackingToken: "T".repeat(43),
};
const noop = () => undefined;
const button = (html: string) => html.match(/<button[^>]*aria-describedby[^>]*>[^<]*<\/button>/)?.[0] ?? "";

describe("C3.3 — confirmar el pedido", () => {
  it("vista previa: con todo listo, el botón confirma un pedido de prueba", () => {
    const html = renderToStaticMarkup(
      <ReviewStep quote={quote()} form={FORM} setForm={noop} go={noop} ups={false} onAcceptPrices={noop} fresh busy={false} onPlace={noop} />,
    );
    expect(button(html)).toContain("Confirmar pedido de prueba");
    expect(button(html)).not.toContain('disabled=""');
    expect(html).toContain("Es un pedido de prueba: aparece en Commerce → Pedidos");
  });

  it("sin cotización al día, con un precio que subió o confirmando: no se puede tocar", () => {
    for (const props of [{ fresh: false }, { ups: true }]) {
      const html = renderToStaticMarkup(
        <ReviewStep quote={quote()} form={FORM} setForm={noop} go={noop} ups={false} onAcceptPrices={noop} fresh busy={false} onPlace={noop} {...props} />,
      );
      expect(button(html)).toContain('disabled=""');
    }
    const placing = renderToStaticMarkup(
      <ReviewStep quote={quote()} form={FORM} setForm={noop} go={noop} ups={false} onAcceptPrices={noop} fresh busy={false} onPlace={noop} placeState={{ status: "placing" }} />,
    );
    expect(button(placing)).toContain("Confirmando…");
    expect(button(placing)).toContain('disabled=""');
  });

  it("si el servidor rechaza: muestra el motivo; si es un corte, ofrece reintentar sin duplicar", () => {
    const conflict = renderToStaticMarkup(
      <ReviewStep
        quote={quote()}
        form={FORM}
        setForm={noop}
        go={noop}
        ups={false}
        onAcceptPrices={noop}
        fresh
        busy={false}
        onPlace={noop}
        placeState={{ status: "failed", failure: placeFailure(409, { code: "PRICE_CHANGED", message: "x" }) }}
      />,
    );
    expect(conflict).toContain("El total cambió mientras confirmabas");
    const cut = renderToStaticMarkup(
      <ReviewStep
        quote={quote()}
        form={FORM}
        setForm={noop}
        go={noop}
        ups={false}
        onAcceptPrices={noop}
        fresh
        busy={false}
        onPlace={noop}
        placeState={{ status: "failed", failure: placeFailure(502, null) }}
      />,
    );
    expect(button(cut)).toContain("Reintentar");
    expect(cut).toContain("si ya se había creado, no se duplica");
  });

  it("los conflictos piden volver a cotizar; los cortes se reintentan con la misma clave", () => {
    expect(placeFailure(409, { code: "PRICE_CHANGED" })).toMatchObject({ requote: true, retryable: false });
    expect(placeFailure(409, { code: "OUT_OF_STOCK" })).toMatchObject({ requote: true, message: expect.stringContaining("Se agotó") });
    expect(placeFailure(409, { code: "CAPACITY_FULL" }).message).toContain("muchos pedidos");
    expect(placeFailure(409, { code: "ORDERS_PAUSED", message: "No estamos tomando pedidos ahora." }).message).toBe("No estamos tomando pedidos ahora.");
    expect(placeFailure(429, { code: "TOO_MANY_PENDING", message: "Ya tenés varios" })).toMatchObject({ retryable: false, message: "Ya tenés varios" });
    expect(placeFailure(503, null)).toMatchObject({ retryable: true, requote: false });
    expect(placeFailure(404, null).message).toBe("Esta tienda no está disponible ahora.");
  });

  it("solo se confirma con el total aceptado", () => {
    const base = { quote: quote(), fresh: true, priceUps: false, totalChangedUnseen: false, placing: false };
    expect(canConfirm(base)).toBe(true);
    expect(canConfirm({ ...base, totalChangedUnseen: true })).toBe(false);
    expect(canConfirm({ ...base, quote: quote({ canPlaceOrder: false }) })).toBe(false);
    expect(canConfirm({ ...base, quote: quote({ ready: false }) })).toBe(false);
  });

  it("cada intento tiene su clave, con el formato que acepta la API", () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
  });

  it("pedido de prueba creado: número, total y acceso a Pedidos; sin datos personales", () => {
    const html = renderToStaticMarkup(<OrderPlaced order={ORDER} store={STORE} links={previewLinks()} />);
    expect(html).toContain("Pedido de prueba #12 creado");
    expect(html).toMatch(/\$\s640/);
    expect(html).toContain("Efectivo al retirar");
    expect(html).toContain(`/dashboard/commerce/pedidos?pedido=${ORDER.id}`);
    expect(html).toContain(`/vista-previa-tienda/pedido/${"T".repeat(43)}`);
    expect(html).toContain("Seguir mi pedido");
    expect(html).not.toContain("Ana");
    expect(html).not.toContain("099");
  });

  it("tienda pública: sin enlace al panel y confirma por la ruta pública", () => {
    const html = renderToStaticMarkup(<OrderPlaced order={{ ...ORDER, test: false }} store={STORE} links={publicLinks("cafe", true)} />);
    expect(html).toContain("Tu pedido #12 está confirmado");
    expect(html).not.toContain("/dashboard");
    expect(publicLinks("cafe", true).checkoutPlace).toBe("/api/storefront/cafe/checkout/place");
    expect(previewLinks().checkoutPlace).toBe("/api/proxy/commerce/storefront/preview/checkout/place");
  });
});
