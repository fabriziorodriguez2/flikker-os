import type { CommerceStoreFields } from "../commerce-view";
import { initialMethods, METHODS_BY_MODE, modesWithoutUsableMethod, toggleMethod } from "./payment-methods";
import { paymentMethodsSummary } from "./step-summary";

const store = (patch: Partial<CommerceStoreFields> = {}) =>
  ({ pickupEnabled: true, deliveryEnabled: true, paymentIntent: null, paymentMethods: null, ...patch }) as CommerceStoreFields;

describe("medios de pago por modalidad (panel)", () => {
  it("cada modalidad ofrece solo su efectivo; Mercado Pago figura como próximamente", () => {
    expect(METHODS_BY_MODE.pickup.map((m) => m.code)).toEqual(["CASH_ON_PICKUP", "MERCADO_PAGO"]);
    expect(METHODS_BY_MODE.delivery.map((m) => m.code)).toEqual(["CASH_ON_DELIVERY", "MERCADO_PAGO"]);
    expect(METHODS_BY_MODE.delivery.find((m) => m.code === "MERCADO_PAGO")?.pending).toBe(true);
  });

  it("sin configurar, sugiere a partir de la intención de C1 (sin guardarla)", () => {
    expect(initialMethods(store({ paymentIntent: { cash: true } }))).toEqual({
      value: { pickup: ["CASH_ON_PICKUP"], delivery: ["CASH_ON_DELIVERY"] },
      saved: false,
    });
    const saved = { pickup: ["CASH_ON_PICKUP" as const], delivery: [] };
    expect(initialMethods(store({ paymentMethods: saved }))).toEqual({ value: saved, saved: true });
  });

  it("marcar y desmarcar mantiene el orden que ve el comprador", () => {
    const a = toggleMethod({ pickup: [], delivery: [] }, "delivery", "MERCADO_PAGO");
    const b = toggleMethod(a, "delivery", "CASH_ON_DELIVERY");
    expect(b.delivery).toEqual(["CASH_ON_DELIVERY", "MERCADO_PAGO"]);
    expect(toggleMethod(b, "delivery", "MERCADO_PAGO").delivery).toEqual(["CASH_ON_DELIVERY"]);
  });

  it("avisa si una modalidad activa solo tiene Mercado Pago (todavía no cobra)", () => {
    expect(modesWithoutUsableMethod({ pickup: ["CASH_ON_PICKUP"], delivery: ["MERCADO_PAGO"] }, store())).toEqual(["delivery"]);
    expect(modesWithoutUsableMethod({ pickup: [], delivery: [] }, store({ deliveryEnabled: false }))).toEqual(["retiro"]);
  });

  it("el resumen muestra los medios por modalidad", () => {
    expect(
      paymentMethodsSummary(store({ paymentMethods: { pickup: ["CASH_ON_PICKUP"], delivery: ["CASH_ON_DELIVERY", "MERCADO_PAGO"] } })),
    ).toEqual([
      ["Retiro", "Efectivo al retirar"],
      ["Delivery", "Efectivo al recibir, Mercado Pago (próximamente)"],
    ]);
    expect(paymentMethodsSummary(store({ paymentIntent: { cash: true } }))).toEqual([["Medios elegidos", "Efectivo · sin conectar todavía"]]);
  });
});
