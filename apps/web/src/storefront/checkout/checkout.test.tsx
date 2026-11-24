import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CheckoutQuote, StorefrontStore } from "../contract";
import { previewLinks, publicLinks } from "../links";
import type { CartState } from "../cart/cart-store";
import {
  blockersFor,
  canAdvance,
  checkoutPayload,
  chooseFulfillment,
  EMPTY_FORM,
  generalBlockers,
  normalizePhone,
  stepTitle,
  chooseOrderedFor,
  prefillSelf,
  validateBuyer,
  type CheckoutForm,
} from "./checkout-form";
import { AddressStep, ReviewStep, Summary } from "./checkout-view";
import { termsText } from "./terms";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => "/vista-previa-tienda/checkout",
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock("next/dynamic", () => () => () => null);

const CART: CartState = {
  v: 1,
  updatedAt: 1,
  lines: [
    {
      key: "p1:v2:o1",
      productId: "11111111-1111-4111-8111-111111111111",
      variantId: "22222222-2222-4222-8222-222222222222",
      optionIds: ["33333333-3333-4333-8333-333333333333"],
      quantity: 2,
      slug: "hamburguesa",
      seen: { name: "Hamburguesa clásica", unitPrice: "530.00", currency: "UYU" },
      addedAt: 1,
    },
  ],
};

const FORM: CheckoutForm = {
  ...EMPTY_FORM,
  buyer: { ...EMPTY_FORM.buyer, name: "Ana Pérez", phone: "099 123 456", orderedFor: "SELF" },
};

function quote(patch: Partial<CheckoutQuote> = {}): CheckoutQuote {
  return {
    version: 1,
    demo: true,
    canPlaceOrder: false,
    placeOrderLabel: "Confirmar pedido · Próximamente",
    ready: true,
    quotedAt: "2026-11-16T15:00:00.000Z",
    quoteHash: "a".repeat(64),
    currency: "UYU",
    cart: {
      demo: true,
      currency: "UYU",
      lines: [
        {
          key: "p1:v2:o1",
          productId: "11111111-1111-4111-8111-111111111111",
          slug: "hamburguesa",
          status: "OK",
          name: "Hamburguesa clásica",
          variantName: "Doble",
          options: [{ groupName: "Extras", name: "Panceta", priceDelta: "60.00" }],
          quantity: 2,
          unitPrice: "530.00",
          total: "1060.00",
          currency: "UYU",
          errors: [],
          image: null,
        },
      ],
      subtotal: "1060.00",
      itemCount: 2,
      valid: true,
      limits: { maxLines: 30, maxUnits: 200, maxPerLine: 99 },
    },
    store: {
      name: "Café La Esquina",
      legalName: "La Esquina SRL",
      published: false,
      address: "Avenida Brasil 2500",
      city: "Montevideo",
      region: "Montevideo",
      phone: "+59829001234",
      email: "hola@laesquina.uy",
      coordinates: { lat: -34.91, lng: -56.15 },
      buyerInstructions: null,
      cancellationPolicy: null,
    },
    operation: {
      accepting: true,
      modes: {
        PICKUP: { mode: "PICKUP", enabled: true, open: true, opensAt: null, hoursToday: [{ open: "11:00", close: "23:00" }], available: true, reason: null },
        DELIVERY: { mode: "DELIVERY", enabled: true, open: true, opensAt: null, hoursToday: [{ open: "11:00", close: "23:00" }], available: true, reason: null },
      },
    },
    fulfillment: "DELIVERY",
    pickup: null,
    delivery: {
      status: "COVERED",
      neighborhood: { id: "mvd-08", name: "Pocitos" },
      zone: { id: "zone-1", name: "Pocitos", etaMinMinutes: 30, etaMaxMinutes: 45 },
      fee: "80.00",
      freeShippingFrom: "1500.00",
      freeShippingApplied: false,
      missingForFreeShipping: "440.00",
      address: { text: "Benito Blanco 1000", apartment: "Apto 302", instructions: null, lat: -34.91, lng: -56.15 },
    },
    minimum: { amount: "400.00", met: true, missing: null },
    payment: {
      options: [
        { code: "CASH_ON_DELIVERY", label: "Efectivo al recibir", description: "Pagás cuando llega tu pedido.", selectable: true, unavailableReason: null },
        { code: "MERCADO_PAGO", label: "Mercado Pago", description: "Próximamente en esta tienda.", selectable: false, unavailableReason: "x" },
      ],
      selected: "CASH_ON_DELIVERY",
      selectedLabel: "Efectivo al recibir",
    },
    buyer: { valid: true, errors: [] },
    consent: {
      version: "commerce-checkout-2026-11-v1",
      orderNotice: "Usamos tu nombre y tu contacto solo para gestionar este pedido con Café La Esquina.",
      whatsapp: "Quiero recibir novedades y promociones de Café La Esquina por WhatsApp.",
      email: "Quiero recibir novedades y promociones de Café La Esquina por email.",
      note: "Es opcional: no cambia nada de tu pedido y podés darte de baja cuando quieras.",
      whatsappGranted: false,
      emailGranted: false,
    },
    notes: null,
    totals: { subtotal: "1060.00", deliveryFee: "80.00", total: "1140.00" },
    warnings: [],
    blockers: [],
    legal: {
      withdrawal: {
        regime: "LEY_17250_ART16",
        days: 5,
        dayKind: "HABILES",
        summary: "Tenés 5 días hábiles para arrepentirte de esta compra, desde que la confirmás o desde que recibís el producto.",
        details: ["Para arrepentirte, avisale al comercio por un medio que deje constancia."],
        exceptions: [],
        exceptionsNote: "",
        upcoming: "Desde el 1.º de enero de 2027 el plazo pasa a 10 días corridos.",
        buttonRequired: false,
        sources: [{ label: "Ley 20.531, artículo 108 (IMPO)", url: "https://www.impo.com.uy/bases/leyes-originales/20531-2026/108" }],
      },
      cancellation: "Podés cancelar sin costo mientras el comercio no haya aceptado tu pedido.",
    },
    loyalty: { offered: true },
    ...patch,
  };
}

const STORE = { name: "Café La Esquina", currency: "UYU", fulfillment: { prepTimeMinutes: 20 } } as unknown as StorefrontStore;

describe("checkout — datos del comprador", () => {
  it("pide nombre y celular; el email es opcional", () => {
    expect(validateBuyer({ ...EMPTY_FORM.buyer, orderedFor: "SELF" })).toEqual({
      name: "Escribí tu nombre.",
      phone: "Necesitamos un celular para coordinar tu pedido.",
    });
    expect(validateBuyer(FORM.buyer)).toEqual({});
    expect(validateBuyer({ ...FORM.buyer, email: "ana@" })).toEqual({ email: "Revisá el email." });
    expect(validateBuyer({ ...FORM.buyer, phone: "099 12" })).toEqual({ phone: "Revisá el número: por ejemplo, 099 123 456." });
  });

  it("normaliza celulares igual que la API", () => {
    expect(normalizePhone("099 123 456")).toBe("+59899123456");
    expect(normalizePhone("+598 99 123 456")).toBe("+59899123456");
    expect(normalizePhone("2901 2345")).toBe("+59829012345");
    expect(normalizePhone("abc")).toBeNull();
  });
});

describe("C5.4 — para quién es el pedido", () => {
  it("D1: nada preseleccionado; sin elegir no se avanza ni se manda 'para mí'", () => {
    expect(EMPTY_FORM.buyer.orderedFor).toBeNull();
    const none = { ...FORM.buyer, orderedFor: null };
    expect(validateBuyer(none)).toEqual({ orderedFor: "Elegí para quién es el pedido." });
    expect(checkoutPayload(CART, { ...FORM, buyer: none }, 2).buyer).not.toHaveProperty("orderedFor");
    expect(canAdvance(1, { ...FORM, buyer: none }, null, true)).toBe(false);
  });

  it("cambiar de modalidad no arrastra datos y al volver los recupera; la cuenta solo completa 'para mí'", () => {
    const mine = { ...FORM.buyer, email: "ana@x.uy" };
    const gift = chooseOrderedFor(mine, "OTHER");
    expect(gift).toMatchObject({ orderedFor: "OTHER", name: "", phone: "", email: "" });
    const back = chooseOrderedFor({ ...gift, name: "Bruno", phone: "098 000 000", purchaserPhone: "091 111 111" }, "SELF");
    expect(back).toMatchObject({ orderedFor: "SELF", name: "Ana Pérez", phone: "099 123 456", email: "ana@x.uy" });
    expect(checkoutPayload(CART, { ...FORM, buyer: back }, 2).buyer).not.toHaveProperty("purchaserPhone");
    expect(chooseOrderedFor(back, "OTHER")).toMatchObject({ name: "Bruno", phone: "098 000 000" });
    const own = { name: "Ana", phone: "099 1", email: "" };
    expect(prefillSelf(gift, own).name).toBe("");
    expect(chooseOrderedFor(prefillSelf(EMPTY_FORM.buyer, own), "SELF").name).toBe("Ana");
  });

  it("el celular propio solo viaja con 'para otra persona'", () => {
    const self = checkoutPayload(CART, { ...FORM, buyer: { ...FORM.buyer, purchaserPhone: "098 000 000" } }, 2).buyer;
    expect(self).toEqual({ name: "Ana Pérez", phone: "099 123 456", orderedFor: "SELF" });
    const gift = checkoutPayload(CART, { ...FORM, buyer: { ...FORM.buyer, orderedFor: "OTHER", purchaserPhone: " 098 765 432 " } }, 2).buyer;
    expect(gift).toEqual({ name: "Ana Pérez", phone: "099 123 456", orderedFor: "OTHER", purchaserPhone: "098 765 432" });
    const anon = checkoutPayload(CART, { ...FORM, buyer: { ...FORM.buyer, orderedFor: "OTHER" } }, 2).buyer;
    expect(anon).not.toHaveProperty("purchaserPhone");
  });

  it("el celular propio es opcional, pero si se escribe tiene que ser válido", () => {
    expect(validateBuyer({ ...FORM.buyer, orderedFor: "OTHER" })).toEqual({});
    expect(validateBuyer({ ...FORM.buyer, orderedFor: "OTHER", purchaserPhone: "12" })).toEqual({ purchaserPhone: "Revisá tu celular: por ejemplo, 099 123 456." });
    expect(validateBuyer({ ...FORM.buyer, orderedFor: "SELF", purchaserPhone: "12" })).toEqual({});
  });
});

describe("checkout — lo que se manda a la API", () => {
  it("solo elecciones y contacto: nunca precios, tarifas, barrio ni totales", () => {
    const form: CheckoutForm = {
      ...FORM,
      fulfillment: "DELIVERY",
      point: { lat: -34.91, lng: -56.15, confirmed: true, addressText: "Benito Blanco 1000", needsConfirmation: false },
      apartment: "Apto 302",
      paymentMethod: "CASH_ON_DELIVERY",
    };
    const payload = checkoutPayload(CART, form, 5);
    const text = JSON.stringify(payload);
    for (const forbidden of ["unitPrice", "seen", "subtotal", "total", "fee", "neighborhood", "zone", "requestedFor", "530"]) {
      expect(text).not.toContain(forbidden);
    }
    expect(payload.delivery).toEqual({
      lat: -34.91,
      lng: -56.15,
      confirmed: true,
      addressText: "Benito Blanco 1000",
      apartment: "Apto 302",
    });
    expect(payload.lines[0]).toMatchObject({ key: "0", quantity: 2 });
  });

  it("los datos personales viajan recién después del primer paso", () => {
    expect(checkoutPayload(CART, FORM, 1).buyer).toBeNull();
    expect(checkoutPayload(CART, FORM, 2).buyer).toEqual({ name: "Ana Pérez", phone: "099 123 456", orderedFor: "SELF" });
  });

  it("promociones: desmarcadas por defecto y la de email solo si dio un email", () => {
    expect(EMPTY_FORM.consent).toEqual({ whatsapp: false, email: false });
    const consent = { whatsapp: true, email: true };
    expect(checkoutPayload(CART, { ...FORM, consent }, 5).consent).toEqual({ whatsapp: true, email: false });
    expect(checkoutPayload(CART, { ...FORM, consent, buyer: { ...FORM.buyer, email: "ana@x.uy" } }, 5).consent).toEqual(consent);
  });

  it("retiro no manda dirección aunque haya quedado una de antes", () => {
    const form: CheckoutForm = {
      ...FORM,
      fulfillment: "PICKUP",
      point: { lat: 1, lng: 1, confirmed: true, addressText: "x", needsConfirmation: false },
    };
    expect(checkoutPayload(CART, form, 5).delivery).toBeNull();
  });
});

describe("checkout — pasos", () => {
  it("volver o cambiar de modalidad no pierde los datos; descarta el efectivo de la otra modalidad", () => {
    const withCash: CheckoutForm = { ...FORM, fulfillment: "DELIVERY", paymentMethod: "CASH_ON_DELIVERY", notes: "sin cebolla" };
    const switched = chooseFulfillment(withCash, "PICKUP");
    expect(switched).toMatchObject({ fulfillment: "PICKUP", paymentMethod: null, notes: "sin cebolla", buyer: FORM.buyer });
    expect(chooseFulfillment(withCash, "DELIVERY")).toBe(withCash);
  });

  it("solo se avanza con la cotización al día y el paso resuelto", () => {
    const q = quote();
    expect(canAdvance(1, FORM, null, false)).toBe(true);
    expect(canAdvance(1, EMPTY_FORM, q, true)).toBe(false);
    expect(canAdvance(2, { ...FORM, fulfillment: "DELIVERY" }, q, true)).toBe(true);
    expect(canAdvance(2, { ...FORM, fulfillment: "DELIVERY" }, q, false)).toBe(false);
    const closed = quote({
      operation: { accepting: true, modes: { ...q.operation.modes, DELIVERY: { ...q.operation.modes.DELIVERY, available: false } } },
    });
    expect(canAdvance(2, { ...FORM, fulfillment: "DELIVERY" }, closed, true)).toBe(false);
    expect(canAdvance(3, { ...FORM, fulfillment: "DELIVERY" }, q, true)).toBe(true);
    expect(canAdvance(3, { ...FORM, fulfillment: "DELIVERY" }, quote({ delivery: { ...q.delivery!, status: "NOT_COVERED" } }), true)).toBe(false);
    expect(canAdvance(3, { ...FORM, fulfillment: "PICKUP" }, q, true)).toBe(true);
    expect(canAdvance(4, { ...FORM, paymentMethod: "CASH_ON_DELIVERY" }, q, true)).toBe(true);
    expect(canAdvance(4, { ...FORM, paymentMethod: "MERCADO_PAGO" }, q, true)).toBe(false);
  });

  it("cada problema se muestra en su paso; los generales en todos", () => {
    const q = quote({
      blockers: [
        { code: "NOT_COVERED", message: "No hacemos envíos a Carrasco.", step: "address" },
        { code: "ORDERS_PAUSED", message: "Pausado.", step: "summary" },
        { code: "BELOW_MINIMUM", message: "Mínimo.", step: "cart" },
      ],
    });
    expect(blockersFor(q, 3).map((b) => b.code)).toEqual(["NOT_COVERED"]);
    expect(blockersFor(q, 4)).toEqual([]);
    expect(generalBlockers(q).map((b) => b.code)).toEqual(["ORDERS_PAUSED", "BELOW_MINIMUM"]);
    expect(stepTitle(3, "PICKUP")).toBe("Retiro");
    expect(stepTitle(3, "DELIVERY")).toBe("Dirección");
  });
});

describe("checkout — pantallas", () => {
  const noop = () => undefined;

  it("resumen: todo lo que se compra, comercio y condiciones; sin pedidos habilitados, confirmar deshabilitado", () => {
    const html = renderToStaticMarkup(
      <ReviewStep quote={quote({ demo: false })} form={FORM} setForm={noop} go={noop} ups={false} onAcceptPrices={noop} fresh busy={false} />,
    );
    expect(html).toContain("Benito Blanco 1000 · Apto 302");
    expect(html).toContain("Barrio Pocitos");
    expect(html).toContain("Efectivo al recibir");
    expect(html).toContain("La Esquina SRL");
    expect(html).toContain("+59829001234");
    expect(html).toContain("Tenés 5 días hábiles para arrepentirte");
    expect(html).toContain("Desde el 1.º de enero de 2027");
    expect(html).toContain("impo.com.uy");
    expect(html).toContain("Podés cancelar sin costo");
    expect(html).toContain("Descargar las condiciones");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Confirmar pedido · Próximamente<\/button>/);
    expect(html).toContain("Muy pronto vas a poder confirmar tu pedido");
    // Promociones: casilla de WhatsApp desmarcada; sin email no hay casilla de email.
    const boxes = html.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).not.toContain("checked");
    expect(html).toContain("Quiero recibir novedades y promociones de Café La Esquina por WhatsApp.");
  });

  it("resumen: si subió un precio, hay que aceptarlo", () => {
    const html = renderToStaticMarkup(
      <ReviewStep quote={quote()} form={FORM} setForm={noop} go={noop} ups onAcceptPrices={noop} fresh busy={false} />,
    );
    expect(html).toContain("Aceptar precios nuevos");
    expect(html).toContain("Revisá lo marcado arriba para poder confirmar.");
  });

  it("dirección aproximada: pide confirmar el punto antes de cotizar el envío", () => {
    const form: CheckoutForm = {
      ...FORM,
      fulfillment: "DELIVERY",
      point: { lat: -34.91, lng: -56.15, confirmed: false, addressText: "Pocitos, Montevideo", needsConfirmation: true },
    };
    const html = renderToStaticMarkup(
      <AddressStep form={form} setForm={noop} quote={quote({ delivery: { ...quote().delivery!, status: "NEEDS_CONFIRMATION" } })} fresh links={previewLinks()} store={STORE} footer={null} onSwitchToPickup={noop} />,
    );
    expect(html).toContain("Confirmá el punto de entrega");
    expect(html).toContain("La dirección es aproximada o el barrio no coincide");
    expect(html).toContain("Confirmar ubicación");
    expect(html).not.toContain("Llegamos a");
  });

  it("fuera de cobertura: lo dice y ofrece cambiar a retiro", () => {
    const form: CheckoutForm = {
      ...FORM,
      fulfillment: "DELIVERY",
      point: { lat: -34.88, lng: -56.05, confirmed: true, addressText: "Rambla", needsConfirmation: false },
    };
    const notCovered = quote({
      delivery: { ...quote().delivery!, status: "NOT_COVERED", neighborhood: { id: "mvd-16", name: "Carrasco" }, zone: null, fee: null },
    });
    const html = renderToStaticMarkup(
      <AddressStep form={form} setForm={noop} quote={notCovered} fresh links={previewLinks()} store={STORE} footer={null} onSwitchToPickup={noop} />,
    );
    expect(html).toContain("No hacemos envíos a Carrasco");
    expect(html).toContain("Cambiar a retiro");
  });

  it("dentro de cobertura: barrio, envío, demora y envío gratis", () => {
    const form: CheckoutForm = {
      ...FORM,
      fulfillment: "DELIVERY",
      point: { lat: -34.91, lng: -56.15, confirmed: true, addressText: "Benito Blanco 1000", needsConfirmation: false },
    };
    const html = renderToStaticMarkup(
      <AddressStep form={form} setForm={noop} quote={quote()} fresh links={previewLinks()} store={STORE} footer={null} onSwitchToPickup={noop} />,
    );
    expect(html).toContain("Llegamos a Pocitos");
    expect(html).toMatch(/\$\s80/);
    expect(html).toContain("30–45 min");
    expect(html).toContain("el envío es gratis");
  });

  it("columna del pedido: subtotal, envío y total de la API", () => {
    const html = renderToStaticMarkup(<Summary quote={quote()} currency="UYU" busy={false} links={previewLinks()} />);
    expect(html).toContain("2 ×</span> Hamburguesa clásica");
    expect(html).toContain("Doble · Panceta");
    expect(html).toMatch(/\$\s1\.060/);
    expect(html).toMatch(/\$\s1\.140/);
    const pickup = renderToStaticMarkup(<Summary quote={quote({ fulfillment: "PICKUP", delivery: null })} currency="UYU" busy={false} links={previewLinks()} />);
    expect(pickup).toContain("Sin costo (retiro)");
  });

  it("recotizando: aviso aparte y los importes sin opacidad (contraste)", () => {
    const busy = renderToStaticMarkup(<Summary quote={quote()} currency="UYU" busy links={previewLinks()} />);
    expect(busy).toContain("Actualizando precios…");
    expect(busy).toContain('role="status"');
    expect(busy).toMatch(/\$\s1\.140/);
    expect(busy).not.toMatch(/opacity-\d/);
    const review = renderToStaticMarkup(
      <ReviewStep quote={quote()} form={FORM} setForm={noop} go={noop} ups={false} onAcceptPrices={noop} fresh busy />,
    );
    expect(review).toContain("Actualizando precios…");
    expect(review).not.toMatch(/tabular-nums[^"]*opacity-|opacity-50/);
    const idle = renderToStaticMarkup(<Summary quote={quote()} currency="UYU" busy={false} links={previewLinks()} />);
    expect(idle).not.toContain("Actualizando precios…");
  });

  it("condiciones descargables sin datos del comprador", () => {
    const text = termsText(quote(), new Date("2026-11-16T15:00:00Z"));
    expect(text).toContain("La Esquina SRL");
    expect(text).toContain("2 × Hamburguesa clásica (Doble · Panceta)");
    expect(text).toMatch(/Total: \$\s1\.140/);
    expect(text).toContain("DERECHO DE ARREPENTIMIENTO");
    expect(text).not.toContain("Ana");
    expect(text).not.toContain("099");
  });

  it("cada modo usa su propio checkout", () => {
    expect(previewLinks()).toMatchObject({
      checkout: "/vista-previa-tienda/checkout",
      checkoutQuote: "/api/proxy/commerce/storefront/preview/checkout/quote",
    });
    expect(publicLinks("cafelaesquina", true)).toMatchObject({
      checkout: "/checkout",
      checkoutQuote: "/api/storefront/cafelaesquina/checkout/quote",
      checkoutAddress: "/api/storefront/cafelaesquina/checkout/address",
    });
  });
});
