import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AlertsCenter, { LiveStatus } from "./alerts-center";
import { mergeAlerts, reconnectDelay, shouldPlay, unseenOrderIds, type OrderAlert } from "./alerts-model";

const alert = (patch: Partial<OrderAlert> = {}): OrderAlert => ({
  id: "a1",
  seq: 10,
  orderId: "o1",
  kind: "NEW_ORDER",
  message: "Nuevo pedido #12 · retiro",
  test: false,
  createdAt: "2026-11-16T15:00:00.000Z",
  state: "NEW",
  sound: true,
  ...patch,
});
const noop = () => undefined;

describe("C3.4 — avisos del panel", () => {
  it("el sonido solo suena si se activó, una vez por aviso y nunca para uno ya visto o gestionado", () => {
    const played = new Set<string>();
    expect(shouldPlay(alert(), played, false)).toBe(false);
    expect(shouldPlay(alert(), played, true)).toBe(true);
    played.add("a1");
    // El mismo aviso que vuelve a llegar (reconexión o respaldo) no suena otra vez.
    expect(shouldPlay(alert(), played, true)).toBe(false);
    expect(shouldPlay(alert({ id: "a2", state: "READ" }), played, true)).toBe(false);
    expect(shouldPlay(alert({ id: "a3", sound: false, kind: "PAYMENT_REVIEW" }), played, true)).toBe(false);
  });

  it("reconexión con espera creciente y tope", () => {
    expect([0, 1, 2, 3, 10].map(reconnectDelay)).toEqual([1_000, 2_000, 4_000, 8_000, 30_000]);
  });

  it("un aviso repetido se une por id (lo nuevo pisa lo viejo) y quedan ordenados", () => {
    const merged = mergeAlerts([alert(), alert({ id: "b", seq: 5 })], [alert({ state: "READ" }), alert({ id: "c", seq: 20 })]);
    expect(merged.map((a) => [a.id, a.state])).toEqual([
      ["c", "NEW"],
      ["a1", "READ"],
      ["b", "NEW"],
    ]);
    expect(unseenOrderIds(merged)).toEqual(new Set(["o1"]));
  });

  it("estado en vivo y campana con contador; sonido apagado hasta que se active", () => {
    expect(renderToStaticMarkup(<LiveStatus status="live" />)).toContain("En vivo");
    expect(renderToStaticMarkup(<LiveStatus status="offline" />)).toContain("actualiza cada 15 s");
    const html = renderToStaticMarkup(
      <AlertsCenter alerts={[alert()]} unread={1} soundOn={false} onToggleSound={noop} onOpenOrder={noop} onMarkAllRead={noop} />,
    );
    expect(html).toContain("Activar sonido");
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain(">1<");
    expect(html).toContain("sin ver");
    const hinted = renderToStaticMarkup(
      <AlertsCenter alerts={[]} unread={0} soundOn={false} soundHint onToggleSound={noop} onOpenOrder={noop} onMarkAllRead={noop} />,
    );
    expect(hinted).toContain("Reactivar sonido");
  });
});
