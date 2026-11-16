import type { CartQuote, CartQuoteLine } from "../contract";
import {
  acceptPrices,
  addLine,
  canContinue,
  CART_MAX_LINES,
  CART_TTL_MS,
  emptyCart,
  lineKey,
  parseCart,
  priceChanges,
  quotePayload,
  removeLine,
  replaceLine,
  serializeCart,
  setQuantity,
  storageKey,
  toCents,
  withLineKeys,
  type NewLine,
} from "./cart-store";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = 1_800_000_000_000;

const latte = (over: Partial<NewLine> = {}): NewLine => ({
  productId: id(1),
  slug: "latte",
  variantId: id(10),
  optionIds: [id(51), id(61)],
  quantity: 1,
  seen: { name: "Latte", unitPrice: "220.70", currency: "UYU" },
  ...over,
});
const medialuna = (over: Partial<NewLine> = {}): NewLine => ({
  productId: id(2),
  slug: "medialuna",
  variantId: null,
  optionIds: [],
  quantity: 2,
  seen: { name: "Medialuna", unitPrice: "45.10", currency: "UYU" },
  ...over,
});

function quoteFor(state: ReturnType<typeof emptyCart>, prices: Record<string, string>, over: Partial<CartQuoteLine> = {}): CartQuote {
  const lines = state.lines.map((l, i) => ({
    key: String(i),
    productId: l.productId,
    slug: l.slug,
    status: "OK" as const,
    name: l.seen.name,
    variantName: null,
    options: [],
    quantity: l.quantity,
    unitPrice: prices[l.productId] ?? l.seen.unitPrice,
    total: "0.00",
    currency: "UYU",
    errors: [],
    image: null,
    ...over,
  }));
  return {
    demo: true,
    currency: "UYU",
    lines,
    subtotal: "0.00",
    itemCount: 0,
    valid: lines.every((l) => l.status === "OK") && lines.length > 0,
    limits: { maxLines: 30, maxUnits: 200, maxPerLine: 99 },
  };
}

describe("C3.1 — carrito en el navegador", () => {
  it("la misma combinación suma cantidad; otra variante o adicionales es otra línea", () => {
    let s = emptyCart(NOW);
    s = addLine(s, latte(), NOW).state;
    s = addLine(s, latte({ optionIds: [id(61), id(51)], quantity: 2 }), NOW).state; // mismo, en otro orden
    s = addLine(s, latte({ variantId: id(11) }), NOW).state;
    s = addLine(s, latte({ optionIds: [id(51)] }), NOW).state;
    expect(s.lines.map((l) => l.quantity)).toEqual([3, 1, 1]);
    expect(lineKey(id(1), id(10), [id(61), id(51)])).toBe(lineKey(id(1), id(10), [id(51), id(61)]));
  });

  it("cantidades: 1–99 por línea, 200 en total y 30 líneas como máximo", () => {
    let s = addLine(emptyCart(NOW), medialuna({ quantity: 98 }), NOW).state;
    const capped = addLine(s, medialuna({ quantity: 5 }), NOW);
    expect(capped.state.lines[0].quantity).toBe(99);
    s = setQuantity(capped.state, capped.state.lines[0].key, 0, NOW).state;
    expect(s.lines[0].quantity).toBe(1);
    s = setQuantity(s, s.lines[0].key, 500, NOW).state;
    expect(s.lines[0].quantity).toBe(99);

    let many = emptyCart(NOW);
    for (let i = 0; i < CART_MAX_LINES; i++) many = addLine(many, medialuna({ productId: id(100 + i), quantity: 1 }), NOW).state;
    const full = addLine(many, medialuna({ productId: id(999) }), NOW);
    expect(full.error).toBe("MAX_LINES");
    expect(full.state.lines).toHaveLength(CART_MAX_LINES);

    let units = addLine(emptyCart(NOW), medialuna({ quantity: 99 }), NOW).state;
    units = addLine(units, medialuna({ productId: id(3), quantity: 99 }), NOW).state;
    const over = addLine(units, medialuna({ productId: id(4), quantity: 5 }), NOW);
    expect(over.error).toBe("MAX_UNITS");
    expect(over.state.lines.reduce((n, l) => n + l.quantity, 0)).toBe(200);
  });

  it("quitar, vaciar y editar (si queda igual a otra línea, se unen)", () => {
    let s = addLine(emptyCart(NOW), latte(), NOW).state;
    s = addLine(s, latte({ variantId: id(11), quantity: 2 }), NOW).state;
    const first = s.lines[0].key;
    s = replaceLine(s, first, latte({ variantId: id(11), quantity: 1 }), NOW).state;
    expect(s.lines).toHaveLength(1);
    expect(s.lines[0]).toMatchObject({ variantId: id(11), quantity: 3 });
    s = removeLine(s, s.lines[0].key, NOW);
    expect(s.lines).toEqual([]);
  });

  it("persistencia: se guarda y se vuelve a leer igual; solo los campos de la selección, sin datos personales", () => {
    let s = addLine(emptyCart(NOW), latte(), NOW).state;
    s = addLine(s, medialuna(), NOW).state;
    const raw = serializeCart(s);
    expect(parseCart(raw, NOW + 1000)).toEqual(s);
    const allowed = ["v", "updatedAt", "lines", "key", "productId", "slug", "variantId", "optionIds", "quantity", "seen", "name", "unitPrice", "currency", "addedAt"];
    const keys = new Set<string>();
    JSON.parse(raw, (k, v) => {
      if (k && Number.isNaN(Number(k))) keys.add(k);
      return v;
    });
    expect([...keys].filter((k) => !allowed.includes(k))).toEqual([]);
    expect(raw).not.toMatch(/phone|email|address|direcci|tel[eé]fono|nombre/i);
  });

  it("una clave por tienda y por modo: nunca se mezclan comercios ni la vista previa con la tienda pública", () => {
    expect(storageKey("preview:store-a")).not.toBe(storageKey("public:store-a"));
    expect(storageKey("public:store-a")).not.toBe(storageKey("public:store-b"));
  });

  it("descarta carritos vencidos, de otra versión o con datos rotos o manipulados", () => {
    const s = addLine(emptyCart(NOW), medialuna(), NOW).state;
    expect(parseCart(serializeCart(s), NOW + CART_TTL_MS + 1).lines).toEqual([]);
    expect(parseCart("no es json", NOW).lines).toEqual([]);
    expect(parseCart(JSON.stringify({ ...s, v: 99 }), NOW).lines).toEqual([]);
    const tampered = JSON.parse(serializeCart(s));
    tampered.lines.push(
      { ...tampered.lines[0], productId: "../../etc" },
      { ...tampered.lines[0], productId: id(7), quantity: -3 },
      { ...tampered.lines[0], productId: id(8), seen: { name: "x", unitPrice: "gratis", currency: "UYU" } },
      { ...tampered.lines[0], productId: id(9), quantity: 5000 },
    );
    const parsed = parseCart(JSON.stringify(tampered), NOW);
    expect(parsed.lines.map((l) => l.productId)).toEqual([id(2), id(9)]);
    expect(parsed.lines[1].quantity).toBe(99);
  });

  it("a la API solo viaja la selección (nunca precios), y las claves vuelven a su línea", () => {
    const s = addLine(addLine(emptyCart(NOW), latte(), NOW).state, medialuna(), NOW).state;
    const payload = quotePayload(s);
    expect(JSON.stringify(payload)).not.toMatch(/unitPrice|seen|220\.70|45\.10/);
    expect(payload.lines.map((l) => l.key)).toEqual(["0", "1"]);
    const q = withLineKeys(s, quoteFor(s, {}))!;
    expect(q.lines.map((l) => l.key)).toEqual(s.lines.map((l) => l.key));
    // Respuesta que no corresponde al carrito: se descarta.
    expect(withLineKeys(addLine(s, latte({ variantId: id(12) }), NOW).state, quoteFor(s, {}))).toBeNull();
  });

  it("cambios de precio: subas piden confirmación; bajas solo se informan; aceptar actualiza lo visto", () => {
    const s = addLine(addLine(emptyCart(NOW), latte(), NOW).state, medialuna(), NOW).state;
    const up = withLineKeys(s, quoteFor(s, { [id(1)]: "240.00" }))!;
    expect(priceChanges(s, up)).toEqual([expect.objectContaining({ name: "Latte", from: "220.70", to: "240.00", direction: "up" })]);
    expect(canContinue(s, up, true)).toBe(false);
    const accepted = acceptPrices(s, up, NOW);
    expect(priceChanges(accepted, up)).toEqual([]);
    expect(canContinue(accepted, up, true)).toBe(true);

    const down = withLineKeys(s, quoteFor(s, { [id(2)]: "40.00" }))!;
    expect(priceChanges(s, down)[0].direction).toBe("down");
    expect(canContinue(s, down, true)).toBe(true);
  });

  it("no se puede seguir con líneas inválidas, agotadas o quitadas, ni con una cotización vieja o fallida", () => {
    const s = addLine(emptyCart(NOW), latte(), NOW).state;
    const ok = withLineKeys(s, quoteFor(s, {}))!;
    expect(canContinue(s, ok, true)).toBe(true);
    expect(canContinue(s, ok, false)).toBe(false); // vieja o con error de red
    expect(canContinue(s, null, true)).toBe(false);
    for (const status of ["INVALID", "UNAVAILABLE", "REMOVED"] as const) {
      expect(canContinue(s, withLineKeys(s, quoteFor(s, {}, { status }))!, true)).toBe(false);
    }
    expect(canContinue(emptyCart(NOW), null, true)).toBe(false);
  });

  it("importes exactos en centavos, sin floats", () => {
    expect(toCents("0.10") + toCents("0.20")).toBe(toCents("0.30"));
    expect(toCents("1234.5")).toBe(BigInt(123450));
    expect(toCents("220.70") > toCents("220.07")).toBe(true);
  });
});
