import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isItemActive, resolveNavSections } from "@/app/(panel)/sidebar";
import { OrderCard, OrderDetailView } from "./orders-client";
import {
  eventLabel,
  money,
  paidCloseWarning,
  paymentTone,
  splitActions,
  statusTone,
  waitingLabel,
  type OrderDetail,
  type OrderSummary,
} from "./orders-model";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => "/dashboard/commerce/pedidos",
  useSearchParams: () => new URLSearchParams(),
}));

const SUMMARY: OrderSummary = {
  id: "11111111-1111-4111-8111-111111111111",
  number: 7,
  test: true,
  status: "PENDING_ACCEPTANCE",
  statusLabel: "Nuevo",
  paymentStatus: "PENDING",
  paymentLabel: "Pendiente de cobro",
  paymentMethod: "CASH_ON_DELIVERY",
  fulfillment: "DELIVERY",
  buyerName: "Ana Pérez",
  neighborhood: "Pocitos",
  itemCount: 2,
  total: "720.00",
  currency: "UYU",
  placedAt: "2026-11-16T15:00:00.000Z",
  expiresAt: "2026-11-16T15:20:00.000Z",
  estimatedReadyAt: null,
  late: true,
  needsAttention: null,
  version: 0,
  primaryAction: "ACCEPT",
};

function detail(patch: Partial<OrderDetail> = {}): OrderDetail {
  return {
    id: SUMMARY.id,
    number: 7,
    test: true,
    version: 2,
    status: "ACCEPTED",
    statusLabel: "Aceptado",
    fulfillment: "DELIVERY",
    deliveryStatus: "NOT_STARTED",
    needsAttention: null,
    late: false,
    buyer: { name: "Ana Pérez", phone: "+59899123456", email: null, masked: false, guest: true },
    deliveryAddress: {
      text: "Benito Blanco 1000",
      apartment: "Apto 3",
      instructions: null,
      lat: -34.91,
      lng: -56.15,
      neighborhood: { id: "mvd-08", name: "Pocitos" },
      zone: { id: "z", name: "Pocitos", fee: "80.00", etaMinMinutes: 30, etaMaxMinutes: 45, freeShippingApplied: false },
    },
    notes: "Sin cebolla",
    items: [
      { id: "i1", productName: "Hamburguesa", variantName: "Doble", sku: null, options: [{ groupName: "Extras", name: "Panceta", priceDelta: "40.00" }], unitPrice: "320.00", quantity: 2, lineTotal: "640.00" },
    ],
    totals: { subtotal: "640.00", deliveryFee: "80.00", discount: "0.00", total: "720.00", currency: "UYU" },
    payment: {
      status: "PENDING",
      label: "Pendiente de cobro",
      method: "CASH_ON_DELIVERY",
      cash: true,
      paidAt: null,
      confirmedBy: null,
      refundedAt: null,
      refundedBy: null,
      canConfirmCash: true,
      cashBlockedReason: null,
      canMarkRefunded: false,
    },
    stock: { reservedUnits: 0, consumedUnits: 2, releasedUnits: 0 },
    times: { placedAt: "2026-11-16T15:00:00.000Z" },
    close: null,
    actions: [
      { action: "START_PREPARING", label: "Empezar a preparar", reasonRequired: false, enabled: true, asksRestock: false },
      { action: "DISPATCH", label: "Salió para entregar", reasonRequired: false, enabled: true, asksRestock: false },
      { action: "CANCEL", label: "Cancelar pedido", reasonRequired: true, enabled: true, asksRestock: false },
    ],
    requests: [],
    events: [
      { id: "e1", type: "order_created", fromStatus: null, toStatus: "PENDING_ACCEPTANCE", paymentFrom: null, paymentTo: "PENDING", actorType: "BUYER", actorName: null, reason: null, createdAt: "2026-11-16T15:00:00.000Z" },
      { id: "e2", type: "order_accepted", fromStatus: "PENDING_ACCEPTANCE", toStatus: "ACCEPTED", paymentFrom: null, paymentTo: null, actorType: "STAFF", actorName: "Lucía Gómez", reason: null, createdAt: "2026-11-16T15:02:00.000Z" },
    ],
    ...patch,
  };
}

const noop = () => undefined;

describe("Commerce → Pedidos", () => {
  it("tarjeta de la bandeja: número, espera en rojo, estado y pago por separado, modalidad y barrio", () => {
    const html = renderToStaticMarkup(<OrderCard order={SUMMARY} serverTime="2026-11-16T15:06:30.000Z" selected={false} onOpen={noop} />);
    expect(html).toContain(">#7<");
    expect(html).toContain("Prueba");
    expect(html).toContain("hace 6 min");
    expect(html).toContain("(demorado)");
    expect(html).toContain("Nuevo");
    expect(html).toContain("Pendiente de cobro");
    expect(html).toContain("Delivery · Pocitos");
    expect(html).toMatch(/\$\s720/);
  });

  it("detalle: acción principal, cancelar aparte y el pago en su propio bloque", () => {
    const html = renderToStaticMarkup(<OrderDetailView detail={detail()} role="OWNER" onChange={noop} onBack={noop} onConflict={noop} />);
    expect(html).toContain("Empezar a preparar");
    expect(html).toContain("Salió para entregar");
    expect(html).toContain("Cancelar…");
    expect(html).toContain('aria-label="Pago"');
    expect(html).toContain("Registrar cobro en efectivo");
    expect(html).toContain("Efectivo al recibir");
    expect(html).toContain("Benito Blanco 1000 · Apto 3");
    expect(html).toContain("Barrio Pocitos");
    expect(html).toContain("Nota del comprador: Sin cebolla");
    expect(html).toContain("tel:+59899123456");
    expect(html).toContain("Lucía Gómez");
  });

  it("completar sin cobrar: el botón está, deshabilitado, con la explicación", () => {
    const html = renderToStaticMarkup(
      <OrderDetailView
        detail={detail({
          status: "DELIVERED",
          statusLabel: "Entregado",
          actions: [{ action: "COMPLETE", label: "Completar", reasonRequired: false, enabled: false, asksRestock: false }],
        })}
        role="OPERATOR"
        onChange={noop}
        onBack={noop}
        onConflict={noop}
      />,
    );
    expect(html).toMatch(/<button title="Registrá el cobro antes de completar"[^>]*disabled=""/);
    expect(html).toContain("Para completar, primero registrá el cobro.");
  });

  it("devolución pendiente: alerta clara y registro manual, nunca automático", () => {
    const html = renderToStaticMarkup(
      <OrderDetailView
        detail={detail({
          status: "CANCELLED",
          statusLabel: "Cancelado",
          needsAttention: "REFUND_REQUIRED",
          actions: [],
          close: { reason: "OUT_OF_STOCK", label: "No hay stock de algo del pedido", note: null, by: "STAFF" },
          payment: { ...detail().payment, status: "REFUND_PENDING", label: "Devolución pendiente", canConfirmCash: false, canMarkRefunded: true },
        })}
        role="OWNER"
        onChange={noop}
        onBack={noop}
        onConflict={noop}
      />,
    );
    expect(html).toContain("Requiere devolución");
    expect(html).toContain("Hacé la devolución por fuera de Flikker y registrala acá.");
    expect(html).toContain("Marcar devolución hecha");
    expect(html).toContain("Cancelado: No hay stock de algo del pedido");
  });

  it("visualizador: contacto enmascarado, sin acciones", () => {
    const html = renderToStaticMarkup(
      <OrderDetailView
        detail={detail({ actions: [], buyer: { name: "Ana Pérez", phone: "•••• 456", email: null, masked: true, guest: true }, payment: { ...detail().payment, canConfirmCash: false } })}
        role="VIEWER"
        onChange={noop}
        onBack={noop}
        onConflict={noop}
      />,
    );
    expect(html).toContain("•••• 456");
    expect(html).not.toContain("tel:");
    expect(html).not.toContain("Registrar cobro");
    expect(html).toContain("Tu rol puede ver los pedidos, pero no cambiarlos.");
  });

  it("reglas de presentación", () => {
    expect(waitingLabel("2026-11-16T15:00:00Z", "2026-11-16T15:00:20Z")).toBe("recién");
    expect(waitingLabel("2026-11-16T15:00:00Z", "2026-11-16T16:05:00Z")).toBe("hace 1 h 5 min");
    expect(statusTone("PENDING_ACCEPTANCE")).toBe("accent");
    expect(statusTone("EXPIRED")).toBe("neutral");
    expect(paymentTone("REFUND_PENDING")).toBe("danger");
    expect(eventLabel({ type: "order_fulfilled", toStatus: "PICKED_UP" }, "PICKUP")).toBe("Retirado");
    expect(eventLabel({ type: "order_fulfilled", toStatus: "DELIVERED" }, "DELIVERY")).toBe("Entregado");
    const { primary, secondary } = splitActions(detail().actions);
    expect(primary.map((a) => a.action)).toEqual(["START_PREPARING", "DISPATCH"]);
    expect(secondary.map((a) => a.action)).toEqual(["CANCEL"]);
    const paid = detail({ payment: { ...detail().payment, status: "PAID" } });
    expect(paidCloseWarning(paid, (v) => money(v, "UYU"))).toMatch(/ya está cobrado \(\$\s720\)/);
    expect(paidCloseWarning(detail(), (v) => money(v, "UYU"))).toBeNull();
  });

  it("menú: Pedidos para todo el equipo solo con Commerce encendido; gana la entrada más específica", () => {
    const labels = (role: string, status: "DISABLED" | "ACTIVE" | "CONFIGURED_UNPUBLISHED") =>
      resolveNavSections({ isCheckinV2: true, isImpersonating: false, role, isPlatformAdmin: false, commerce: { status, introSeen: true, setupStep: 6 } })
        .flatMap((s) => s.items)
        .map((i) => i.label);
    expect(labels("OPERATOR", "CONFIGURED_UNPUBLISHED")).toContain("Pedidos");
    expect(labels("OPERATOR", "CONFIGURED_UNPUBLISHED")).not.toContain("Tienda online");
    expect(labels("OWNER", "ACTIVE")).toEqual(expect.arrayContaining(["Tienda online", "Pedidos"]));
    expect(labels("OWNER", "DISABLED")).not.toContain("Pedidos");
    const hrefs = ["/dashboard/commerce", "/dashboard/commerce/pedidos"];
    expect(isItemActive("/dashboard/commerce/pedidos", "/dashboard/commerce", hrefs)).toBe(false);
    expect(isItemActive("/dashboard/commerce/pedidos", "/dashboard/commerce/pedidos", hrefs)).toBe(true);
    expect(isItemActive("/dashboard/commerce/productos", "/dashboard/commerce", hrefs)).toBe(true);
  });
});

describe("C3.5 — delivery: listo para salir", () => {
  it("tiene el mismo tono que los demás estados listos", () => {
    expect(statusTone("READY_FOR_DELIVERY")).toBe(statusTone("READY_FOR_PICKUP"));
  });
});
