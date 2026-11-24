import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PurchaseDetailView } from "./compras/[ref]/purchase-detail-client";
import { PurchasesView } from "./purchases-tab";
import { stampLabel, totalLabel, trackingText, type PurchaseDetail, type PurchaseStamp, type PurchasesPage } from "./purchases-model";

const REF = "2cc7ffa5-51d7-413c-bc94-e066f7870d1a";
const stamp = (kind: PurchaseStamp["kind"], reason: string | null = null, needsReview = false): PurchaseStamp => ({ kind, reason, needsReview });
const item: PurchasesPage["items"][number] = {
  ref: REF,
  number: 42,
  placedAt: "2026-11-20T15:00:00.000Z",
  merchant: { businessId: "b1", name: "Café La Esquina", storeUrl: "https://cafe.flikker.uy" },
  status: { title: "Pedido terminado", phase: "DONE" },
  payment: { status: "PAID", title: "Pagado", detail: "Pagaste en efectivo.", amount: "530.00" },
  fulfillment: "PICKUP",
  total: "530.00",
  currency: "UYU",
  stamp: stamp("EFFECTIVE"),
};
const detail: PurchaseDetail = {
  ...item,
  logoUrl: null,
  statusDetail: "¡Gracias por tu compra!",
  completedAt: null,
  items: [{ name: "Hamburguesa", variant: "Doble", options: ["Panceta"], unitPrice: "250.00", quantity: 2, total: "500.00" }],
  totals: { subtotal: "500.00", discount: "50.00", deliveryFee: "80.00", total: "530.00" },
  pickupAddress: "Avenida Brasil, Montevideo",
  refund: null,
  claim: { receipt: "RC-ABCD2345", linkedAt: "2026-11-21T15:00:00.000Z" },
  tracking: { available: true, readOnly: false },
};
const list = (p: Partial<React.ComponentProps<typeof PurchasesView>> = {}) =>
  renderToStaticMarkup(
    <PurchasesView
      merchants={[
        { businessId: "b1", name: "Café La Esquina", purchases: 1 },
        { businessId: "b2", name: "Almacén", purchases: 2 },
      ]}
      filter=""
      onFilter={() => undefined}
      page={{ items: [item], logos: {}, nextCursor: "c" }}
      status="ok"
      more="idle"
      onMore={() => undefined}
      onRetry={() => undefined}
      {...p}
    />,
  );

describe("C5.5 — Mis compras", () => {
  it("solo 'Sumó un sello' cuando la tarjeta avanzó; el resto nunca lo dice", () => {
    expect(stampLabel(stamp("EFFECTIVE")).title).toBe("Sumó un sello");
    const others = [stamp("COVERED_BY_VISIT"), stamp("SAME_DAY_PURCHASE"), stamp("NO_CARD"), stamp("PENDING"), stamp("NOT_ELIGIBLE", "BELOW_MINIMUM"), stamp("REVERSED"), stamp("EFFECTIVE", null, true)];
    const titles = others.map((s) => stampLabel(s).title);
    expect(new Set(titles).size).toBe(titles.length);
    for (const t of titles) expect(t).not.toMatch(/sumó|\+1/i);
  });

  it("lista: comercio, número, total, estado, modalidad, sello, detalle y tienda; 'Todos los comercios' por defecto", () => {
    const html = list();
    for (const t of ["Café La Esquina", "Pedido #42", "$ 530", "Total pagado", "Pedido terminado", "Retiro", "Sumó un sello", "Ver más compras"]) expect(html).toContain(t);
    expect(html).toContain(`href="/mi-flikker/compras/${REF}"`);
    expect(html).toContain('href="https://cafe.flikker.uy"');
    expect(html).toMatch(/<option value="" selected="">Todos los comercios/);
    expect(list({ page: { items: [{ ...item, merchant: { ...item.merchant, storeUrl: null } }], logos: {}, nextCursor: null } })).not.toContain("Ir a la tienda");
  });

  it("carga, error, vacío y vacío con filtro", () => {
    expect(list({ status: "loading" })).toContain('aria-busy="true"');
    expect(list({ status: "error" })).toContain("Probar de nuevo");
    const empty = { items: [], logos: {}, nextCursor: null };
    expect(list({ page: empty, merchants: [] })).toContain("Todavía no tenés compras online");
    expect(list({ page: empty, filter: "b2" })).toContain("Sin compras en este comercio");
    expect(list({ more: "error" })).toContain("No pudimos cargar más compras");
  });

  it("total: pagado, a pagar o neutro si no se concretó", () => {
    const pay = (status: string) => ({ ...item.payment, status });
    expect(totalLabel({ ...item, payment: pay("PENDING"), status: { title: "", phase: "IN_PROGRESS" } })).toBe("Total a pagar");
    expect(totalLabel({ ...item, payment: pay("VOIDED"), status: { title: "", phase: "CLOSED" } })).toBe("Total");
    expect(totalLabel({ ...item, payment: pay("REFUNDED") })).toBe("Total");
  });

  it("detalle: productos, descuentos, total, pago, devolución y seguimiento por formulario (sin token en el HTML)", () => {
    const html = renderToStaticMarkup(<PurchaseDetailView data={{ ...detail, refund: { status: "PARTIAL", amount: "100.00", at: null } }} />);
    for (const t of ["Hamburguesa", "Doble · Panceta", "$ 250 c/u", "− $ 50", "Devolución parcial", "$ 100", "RC-ABCD2345", "Seguir el pedido"]) expect(html).toContain(t);
    expect(html).toContain(`action="/api/mi-flikker/purchases/${REF}/tracking"`);
    expect(html).toContain('method="post"');
    expect(html).not.toMatch(/\/pedido\/[A-Za-z0-9_-]{43}/);
  });

  it("sin seguimiento seguro: explica por qué y el historial queda", () => {
    const html = renderToStaticMarkup(<PurchaseDetailView data={{ ...detail, tracking: { available: false, reason: "EXPIRED" }, merchant: { ...detail.merchant, storeUrl: null } }} trackingNotice="REVOKED" />);
    expect(html).toContain(trackingText("EXPIRED"));
    expect(html).toContain(trackingText("REVOKED"));
    expect(html).not.toContain("Seguir el pedido");
    expect(html).toContain("La tienda online no está disponible ahora");
  });
});
