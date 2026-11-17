import { ageLabel, repairFor, totalProblems, type ProblemGroup, type ProblemItem } from "./problems-model";

const item = (patch: Partial<ProblemItem> = {}): ProblemItem => ({
  orderId: "o1",
  businessId: "b1",
  storeId: "s1",
  number: 7,
  test: false,
  since: "2026-11-16T10:00:00.000Z",
  detail: "x",
  ...patch,
});

describe("C3.5 — pedidos con problemas (admin)", () => {
  it("cada reparación va al endpoint del motor que corresponde", () => {
    expect(repairFor("NOTIFICATIONS_DEAD", item({ refId: "n1" }))?.path).toBe("/api/proxy/platform/commerce/notifications/n1/retry");
    expect(repairFor("OUTBOX_DEAD", item({ refId: "e1" }))?.path).toBe("/api/proxy/platform/commerce/outbox/e1/requeue");
    expect(repairFor("PAYMENTS_PROCESSING", item({ refId: "sim-1" }))?.path).toBe("/api/proxy/platform/commerce/payments/sim-1/reconcile");
    expect(repairFor("RESERVATIONS_INCONSISTENT", item())?.path).toBe("/api/proxy/platform/commerce/stores/s1/sweep");
  });

  it("lo que decide el comercio (aceptar, devolver, responder) no tiene botón de admin", () => {
    for (const key of ["PAID_UNANSWERED", "REFUNDS_PENDING", "REQUESTS_OPEN", "PAYMENT_REVIEW"] as const) {
      expect(repairFor(key, item({ refId: "r" }))).toBeNull();
    }
    expect(repairFor("NOTIFICATIONS_DEAD", item())).toBeNull(); // sin id, sin botón
  });

  it("los ids se escapan en la ruta", () => {
    expect(repairFor("PAYMENTS_PROCESSING", item({ refId: "a/../b" }))?.path).toContain("a%2F..%2Fb");
  });

  it("cuenta problemas sin los pedidos de prueba salvo que se pidan; antigüedad legible", () => {
    const groups: ProblemGroup[] = [
      { key: "OUTBOX_DEAD", title: "", items: [item(), item({ test: true })] },
      { key: "REQUESTS_OPEN", title: "", items: [item()] },
    ];
    expect(totalProblems(groups, false)).toBe(2);
    expect(totalProblems(groups, true)).toBe(3);
    expect(ageLabel("2026-11-16T10:00:00.000Z", "2026-11-16T10:25:00.000Z")).toBe("25 min");
    expect(ageLabel("2026-11-16T10:00:00.000Z", "2026-11-16T15:00:00.000Z")).toBe("5 h");
    expect(ageLabel("2026-11-10T10:00:00.000Z", "2026-11-16T10:00:00.000Z")).toBe("6 días");
  });
});
