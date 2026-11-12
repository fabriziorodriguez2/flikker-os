import { canJumpTo, initialStep, nextStep, previousStep } from "./setup-steps";
import { identityFieldProblem } from "./identity-rules";
import { copyDayToAll, dayProblem, hoursProblem, hoursSummary } from "./hours";
import { zoneSummary } from "./zone-geometry";
import {
  applyCommonToAll,
  applyLegacyPreview,
  urbanBounds,
  buildItems,
  clearSelection,
  EMPTY_CONDITIONS,
  effective,
  feeLabel,
  filterNeighborhoods,
  selectAll,
  type SelectionState,
  setOverride,
  stateFromSaved,
  toggle,
} from "./neighborhood-selection";
import { paymentSummary, pendingItems } from "./step-summary";

describe("navegación del onboarding de Commerce", () => {
  it("solo retiro: el paso de zonas no aplica, ni al avanzar ni al volver", () => {
    expect(nextStep(2, false)).toBe(4);
    expect(previousStep(4, false)).toBe(2);
    expect(nextStep(2, true)).toBe(3);
    expect(previousStep(4, true)).toBe(3);
    expect(nextStep(6, true)).toBe(6);
    expect(previousStep(1, true)).toBe(1);
  });

  it("retoma en el último paso guardado; no deja saltar adelante", () => {
    const view = { status: "SETUP_IN_PROGRESS" as const, setupStep: 4, store: null };
    expect(initialStep(view, null)).toBe(4);
    expect(initialStep(view, 2)).toBe(2);
    expect(initialStep(view, 6)).toBe(4);
    expect(canJumpTo(5, 4, true)).toBe(false);
    expect(canJumpTo(3, 4, false)).toBe(false);
  });

  it("una tienda configurada se edita en el paso pedido, sin repetir todo", () => {
    const view = {
      status: "CONFIGURED_UNPUBLISHED" as const,
      setupStep: 6,
      store: { deliveryEnabled: true } as never,
    };
    expect(initialStep(view, 3)).toBe(3);
    expect(initialStep(view, null)).toBe(6);
  });
});

describe("validación de campos antes de autoguardar", () => {
  it.each([
    ["email", "pedidos@bar", "Revisá el email."],
    ["email", "pedidos@bar.uy", null],
    ["phone", "099 abc", "Usá solo números, espacios y guiones (mínimo 6)."],
    ["phone", "+598 99 123 456", null],
    ["subdomain", "Bar", "Usá solo letras minúsculas, números y guiones (sin tildes ni espacios)."],
    ["subdomain", "ba", "Tiene que tener entre 3 y 30 caracteres."],
    ["subdomain", "bar-fraternidad", null],
    ["publicName", "A", "Escribí al menos 2 letras."],
    ["city", "", null],
  ])("%s = %j", (key, value, expected) => {
    expect(identityFieldProblem(key, value)).toBe(expected);
  });
});

describe("horarios", () => {
  it("resume agrupando días iguales y marca el cruce de medianoche", () => {
    expect(
      hoursSummary({
        mon: [{ open: "09:00", close: "13:00" }],
        tue: [{ open: "09:00", close: "13:00" }],
        wed: [{ open: "09:00", close: "13:00" }],
        sat: [{ open: "20:00", close: "02:00" }],
      }),
    ).toBe("Lun a Mié 09:00–13:00 · Jue a Vie cerrado · Sáb 20:00–02:00 (+1) · Dom cerrado");
    expect(hoursSummary(null)).toBe("Sin definir");
    expect(hoursSummary({})).toBe("Cerrado todos los días");
  });

  it("avisa superposiciones y horas incompletas antes de mandar", () => {
    expect(dayProblem([{ open: "09:00", close: "14:00" }, { open: "13:00", close: "18:00" }])).toBe(
      "Hay franjas que se superponen.",
    );
    expect(dayProblem([{ open: "", close: "14:00" }])).toBe("Completá las horas.");
    expect(dayProblem([{ open: "20:00", close: "02:00" }, { open: "09:00", close: "13:00" }])).toBeNull();
    expect(hoursProblem({ fri: [{ open: "10:00", close: "10:00" }] })).toContain("Viernes");
  });

  it("copiar un día a todos", () => {
    const all = copyDayToAll({ mon: [{ open: "10:00", close: "18:00" }] }, "mon");
    expect(Object.keys(all)).toHaveLength(7);
    expect(all.sun).toEqual([{ open: "10:00", close: "18:00" }]);
  });
});

describe("barrios (selección y tarifas)", () => {
  const names = { a: "Pocitos", b: "Punta Carretas", c: "Cordón", d: "Centro" };
  const base = (): SelectionState => ({
    selected: [],
    common: { ...EMPTY_CONDITIONS, fee: "80", minOrderAmount: "400" },
    overrides: {},
  });

  it("tocar selecciona; volver a tocar deselecciona; varios a la vez", () => {
    let s = toggle(base(), "a");
    s = toggle(s, "b");
    expect(s.selected).toEqual(["a", "b"]);
    s = toggle(s, "a");
    expect(s.selected).toEqual(["b"]);
  });

  it("seleccionar todos y limpiar", () => {
    const all = selectAll(toggle(base(), "c"), ["a", "b", "c", "d"]);
    expect(all.selected).toEqual(["c", "a", "b", "d"]);
    expect(clearSelection(all).selected).toEqual([]);
  });

  it("tarifa común para varios y tarifas propias (Pocitos y Punta Carretas $80, Cordón $120, Centro $140)", () => {
    let s = selectAll(base(), ["a", "b", "c", "d"]);
    s = setOverride(s, "c", "fee", "120");
    s = setOverride(s, "d", "fee", "140");
    const built = buildItems(s, names);
    expect(built).toEqual({
      ok: true,
      items: [
        { neighborhoodId: "a", fee: 80, minOrderAmount: 400, etaMinMinutes: null, etaMaxMinutes: null, freeShippingFrom: null },
        { neighborhoodId: "b", fee: 80, minOrderAmount: 400, etaMinMinutes: null, etaMaxMinutes: null, freeShippingFrom: null },
        { neighborhoodId: "c", fee: 120, minOrderAmount: 400, etaMinMinutes: null, etaMaxMinutes: null, freeShippingFrom: null },
        { neighborhoodId: "d", fee: 140, minOrderAmount: 400, etaMinMinutes: null, etaMaxMinutes: null, freeShippingFrom: null },
      ],
    });
    // Vaciar la tarifa propia vuelve a la común; "usar la común en todos" borra excepciones.
    expect(effective(setOverride(s, "c", "fee", ""), "c").fee).toBe("80");
    expect(applyCommonToAll(s, "fee").overrides).toEqual({});
  });

  it("deseleccionar saca el barrio del envío", () => {
    const s = toggle(selectAll(base(), ["a", "b"]), "a");
    const built = buildItems(s, names);
    expect(built.ok && built.items.map((i) => i.neighborhoodId)).toEqual(["b"]);
  });

  it("sin tarifa, con montos inválidos o tiempos al revés no se manda (y dice qué barrio)", () => {
    const noFee = { ...base(), common: { ...EMPTY_CONDITIONS }, selected: ["a"] };
    expect(buildItems(noFee, names)).toEqual({ ok: false, error: "Falta la tarifa de envío." });
    let s = setOverride(selectAll(base(), ["a", "c"]), "c", "fee", "-5");
    expect(buildItems(s, names)).toMatchObject({ ok: false, error: expect.stringContaining("(Cordón)") });
    s = setOverride(selectAll(base(), ["a"]), "a", "fee", "10,555");
    expect(buildItems(s, names)).toMatchObject({ ok: false });
    s = { ...selectAll(base(), ["a"]), common: { ...base().common, etaMinMinutes: "50", etaMaxMinutes: "20" } };
    expect(buildItems(s, names)).toMatchObject({ ok: false, error: expect.stringContaining("mínimo") });
    expect(buildItems(base(), names)).toEqual({ ok: true, items: [] });
  });

  it("reconstruye común + excepciones desde lo guardado", () => {
    const saved = [
      { neighborhoodId: "a", name: "Pocitos", fee: 80, minOrderAmount: 400, etaMinMinutes: 20, etaMaxMinutes: 35, freeShippingFrom: null },
      { neighborhoodId: "b", name: "Punta Carretas", fee: 80, minOrderAmount: 400, etaMinMinutes: 20, etaMaxMinutes: 35, freeShippingFrom: null },
      { neighborhoodId: "d", name: "Centro", fee: 140, minOrderAmount: 400, etaMinMinutes: 20, etaMaxMinutes: 35, freeShippingFrom: 2000 },
    ];
    const s = stateFromSaved(saved);
    expect(s.common).toMatchObject({ fee: "80", minOrderAmount: "400", etaMinMinutes: "20", freeShippingFrom: "" });
    expect(s.overrides).toEqual({ d: { fee: "140", freeShippingFrom: "2000" } });
    const built = buildItems(s, names);
    expect(built.ok && built.items.find((i) => i.neighborhoodId === "d")).toMatchObject({ fee: 140, freeShippingFrom: 2000 });
  });

  it("búsqueda sin tildes ni mayúsculas", () => {
    const list = [{ name: "Cordón" }, { name: "Malvín Norte" }, { name: "Centro" }];
    expect(filterNeighborhoods(list, "cordon")).toEqual([{ name: "Cordón" }]);
    expect(filterNeighborhoods(list, "MALVIN")).toEqual([{ name: "Malvín Norte" }]);
    expect(filterNeighborhoods(list, "  ")).toHaveLength(3);
  });

  it("etiqueta de tarifa en el mapa", () => {
    expect(feeLabel("UYU", "80")).toBe("UYU 80");
    expect(feeLabel("UYU", "0")).toBe("envío gratis");
    expect(feeLabel("UYU", "")).toBe("sin tarifa");
  });

  it("resumen de un barrio en palabras del dueño", () => {
    const zone = {
      id: "z", name: "Pocitos", kind: "NEIGHBORHOOD" as const, centerLat: null, centerLng: null, radiusMeters: null,
      geometry: null, color: "#9188F5", fee: 80, minOrderAmount: 400, etaMinMinutes: 20, etaMaxMinutes: 35,
      freeShippingFrom: 1500, active: true, priority: 0,
    };
    expect(zoneSummary(zone, "UYU")).toBe("Envío UYU 80 · mínimo UYU 400 · 20–35 min · gratis desde UYU 1.500");
  });
});

describe("resumen final", () => {
  it("medios de pago: solo intención, nunca 'conectado'", () => {
    expect(paymentSummary({ mercadoPago: true, cash: true })).toBe(
      "Mercado Pago, Efectivo · sin conectar todavía",
    );
    expect(paymentSummary(null)).toBe("Sin elegir");
  });

  it("pendientes: lo que falta configurar más lo que falta para vender", () => {
    const items = pendingItems({
      steps: [
        { step: 1, title: "", complete: true, problems: [] },
        { step: 2, title: "", complete: false, problems: ["Elegí al menos una forma de entrega."] },
        { step: 3, title: "", complete: true, problems: [] },
        { step: 4, title: "", complete: true, problems: [] },
        { step: 5, title: "", complete: true, problems: [] },
        { step: 6, title: "", complete: false, problems: ["Elegí al menos una forma de entrega."] },
      ],
      publication: {
        canPublish: false,
        blockers: [
          { code: "SETUP_INCOMPLETE", message: "x" },
          { code: "SALES_NOT_AVAILABLE", message: "La venta online todavía no está disponible." },
        ],
      },
    });
    expect(items).toEqual([
      "Elegí al menos una forma de entrega.",
      "La venta online todavía no está disponible.",
    ]);
  });
});

describe("vista ampliada y conversión de zonas anteriores", () => {
  const square = (x: number, y: number, size: number) => [
    [
      [
        [x, y],
        [x + size, y],
        [x + size, y + size],
        [x, y + size],
        [x, y],
      ],
    ],
  ];

  it("la zona urbana encuadra los barrios chicos, no el campo", () => {
    const collection = {
      features: [
        { geometry: { coordinates: square(0, 0, 0.01) } },
        { geometry: { coordinates: square(0.01, 0, 0.01) } },
        { geometry: { coordinates: square(0.02, 0, 0.012) } },
        { geometry: { coordinates: square(-0.5, 0.2, 0.4) } }, // rural grande
      ],
    };
    expect(urbanBounds(collection)).toEqual([0, 0, 0.032, 0.012]);
    expect(urbanBounds({ features: [] })).toBeNull();
  });

  const preview = [
    { neighborhoodId: "a", name: "Pocitos", coveragePercent: 92, recommended: true, fee: 95, minOrderAmount: null, etaMinMinutes: null, etaMaxMinutes: null, freeShippingFrom: null, fromZone: "Vieja" },
    { neighborhoodId: "b", name: "Buceo", coveragePercent: 12, recommended: false, fee: 95, minOrderAmount: null, etaMinMinutes: null, etaMaxMinutes: null, freeShippingFrom: null, fromZone: "Vieja" },
  ];

  it("solo se habilitan los barrios confirmados, con la tarifa de su zona anterior", () => {
    const empty: SelectionState = { selected: [], common: { ...EMPTY_CONDITIONS }, overrides: {} };
    const next = applyLegacyPreview(empty, preview, ["a"]);
    expect(next.selected).toEqual(["a"]);
    expect(effective(next, "a").fee).toBe("95");
    expect(applyLegacyPreview(empty, preview, [])).toBe(empty);
  });

  it("si ya había barrios, la conversión se suma sin pisar la tarifa común", () => {
    const current: SelectionState = { selected: ["c"], common: { ...EMPTY_CONDITIONS, fee: "80" }, overrides: {} };
    const next = applyLegacyPreview(current, preview, ["a", "b"]);
    expect(next.selected).toEqual(["c", "a", "b"]);
    expect(next.common.fee).toBe("80");
    expect(effective(next, "a").fee).toBe("95");
    expect(effective(next, "c").fee).toBe("80");
  });
});
