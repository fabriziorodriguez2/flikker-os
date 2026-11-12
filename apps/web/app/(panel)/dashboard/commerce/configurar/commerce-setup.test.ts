import type { CommerceZone } from "../commerce-view";
import { canJumpTo, initialStep, nextStep, previousStep } from "./setup-steps";
import { identityFieldProblem } from "./identity-rules";
import { copyDayToAll, dayProblem, hoursProblem, hoursSummary } from "./hours";
import {
  centroid,
  circleRing,
  closeRing,
  openRing,
  parseZoneForm,
  translate,
  zoneSummary,
  zoneToForm,
} from "./zone-geometry";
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

describe("zonas (lado cliente)", () => {
  const zone: CommerceZone = {
    id: "z1",
    name: "Centro",
    kind: "RADIUS",
    centerLat: -34.9,
    centerLng: -56.16,
    radiusMeters: 1500,
    geometry: { type: "Polygon", coordinates: [circleRing({ lat: -34.9, lng: -56.16 }, 1500)] },
    color: "#5C6BC0",
    fee: 80,
    minOrderAmount: 400,
    etaMinMinutes: 20,
    etaMaxMinutes: 35,
    freeShippingFrom: 1500,
    active: true,
    priority: 0,
  };

  it("formulario: precarga, valida montos, tiempos y radio", () => {
    const form = zoneToForm(zone);
    expect(form).toMatchObject({ name: "Centro", fee: "80", radiusKm: "1.5" });
    expect(parseZoneForm(form)).toMatchObject({ ok: true, values: { fee: 80, radiusMeters: 1500 } });
    expect(parseZoneForm({ ...form, fee: "" })).toMatchObject({ ok: false });
    expect(parseZoneForm({ ...form, fee: "-3" })).toMatchObject({ ok: false });
    expect(parseZoneForm({ ...form, fee: "10,555" })).toMatchObject({ ok: false });
    expect(parseZoneForm({ ...form, fee: "99,5" })).toMatchObject({ ok: true, values: { fee: 99.5 } });
    expect(parseZoneForm({ ...form, etaMinMinutes: "40", etaMaxMinutes: "20" })).toMatchObject({ ok: false });
    expect(parseZoneForm({ ...form, radiusKm: "40" })).toMatchObject({ ok: false });
    expect(parseZoneForm({ ...form, name: "  " })).toMatchObject({ ok: false });
  });

  it("resumen en palabras del dueño", () => {
    expect(zoneSummary(zone, "UYU")).toBe(
      "Envío UYU 80 · mínimo UYU 400 · 20–35 min · gratis desde UYU 1.500",
    );
    expect(zoneSummary({ ...zone, fee: 0, minOrderAmount: null, etaMinMinutes: null, freeShippingFrom: null }, "UYU")).toBe(
      "Envío gratis · ~35 min",
    );
  });

  it("anillos, centro y mover la zona entera", () => {
    const vertices: [number, number][] = [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
    ];
    expect(openRing(closeRing(vertices))).toEqual(vertices);
    expect(centroid(vertices)).toEqual({ lat: 1, lng: 1 });
    expect(translate(vertices, 1, -1)[0]).toEqual([1, -1]);
    const ring = circleRing({ lat: -34.9, lng: -56.16 }, 1000);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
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
