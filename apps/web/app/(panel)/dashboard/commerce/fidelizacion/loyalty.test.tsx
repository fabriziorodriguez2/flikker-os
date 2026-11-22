import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewsCard, StampsCard } from "./loyalty-client";
import { dayLabel, money, parseMinAmount, reviewCopy, type LoyaltyView } from "./loyalty-model";

const base: LoyaltyView = {
  store: { stampsEnabled: false, minAmount: null, currency: "UYU" },
  pass: { active: true, rewardName: "Café gratis" },
  reviews: [],
};
const stamps = (view: LoyaltyView, enabled = false, minError?: string) =>
  renderToStaticMarkup(
    <StampsCard
      view={view}
      enabled={enabled}
      minAmount=""
      minError={minError}
      dirty={false}
      saving={false}
      onToggle={() => undefined}
      onMinAmount={() => undefined}
      onSave={() => undefined}
    />,
  );

describe("C5.1 — Commerce → Fidelización", () => {
  it("con Flikker Pass activo: explica el sello conjunto del día y la recompensa", () => {
    const html = stamps(base);
    expect(html).toContain("Café gratis");
    expect(html).toContain("suma un solo sello");
    expect(html).toContain("Apagado");
    expect(html).toContain('role="switch"');
    expect(html).toContain("Los pedidos de prueba nunca suman");
  });

  it("sin Flikker Pass: lo dice, enlaza a Programa y no deja prender el interruptor", () => {
    const html = stamps({ ...base, pass: { active: false, rewardName: null } });
    expect(html).toContain("Flikker Pass inactivo");
    expect(html).toContain('href="/dashboard/programa"');
    expect(html).toMatch(/role="switch"[^>]*disabled/);
  });

  it("incidencias: título, pedido, cliente y acción; sin incidencias, un texto claro", () => {
    expect(renderToStaticMarkup(<ReviewsCard reviews={[]} currency="UYU" busy={null} onResolve={() => undefined} />)).toContain(
      "No hay compras devueltas",
    );
    const html = renderToStaticMarkup(
      <ReviewsCard
        reviews={[
          {
            id: "c1",
            reason: "REWARD_ALREADY_UNLOCKED",
            reversalReason: "FULL_REFUND",
            reversedAt: "2026-11-20T15:00:00.000Z",
            localDay: "2026-11-19",
            order: { id: "o1", number: 1043, total: "500.00" },
            customer: { id: "u1", name: "Ana" },
          },
        ]}
        currency="UYU"
        busy={null}
        onResolve={() => undefined}
      />,
    );
    expect(html).toContain("Premio desbloqueado con una compra devuelta");
    expect(html).toContain("Pedido #1043");
    expect(html).toContain("Ana");
    expect(html).toContain("19/11/2026");
    expect(html).toContain("Devolución total");
    expect(html).toContain('href="/dashboard/commerce/pedidos?pedido=o1"');
    expect(html).toContain("Marcar como revisada");
  });

  it("importe mínimo: acepta coma o punto, vacío es sin mínimo, rechaza lo inválido", () => {
    expect(parseMinAmount("250")).toBe("250.00");
    expect(parseMinAmount("250,5")).toBe("250.50");
    expect(parseMinAmount(" ")).toBeNull();
    expect(parseMinAmount("-3")).toBeUndefined();
    expect(parseMinAmount("1.234")).toBeUndefined();
    expect(money("500.00", "UYU")).toMatch(/^UYU 500$/);
    expect(dayLabel("2026-01-05")).toBe("05/01/2026");
    expect(reviewCopy("OTRA").title).toBe("Compra devuelta para revisar");
  });
});
