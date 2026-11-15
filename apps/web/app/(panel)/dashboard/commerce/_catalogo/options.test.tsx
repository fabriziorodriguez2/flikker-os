import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  draftToGroupPayload,
  groupDraftProblem,
  priceLabel,
  ruleLabel,
  toggleOption,
  type GroupDraft,
  type ModifierGroup,
  type ProductDetail,
} from "./catalog-format";
import GroupEditor from "./group-editor";
import SelectionPreview from "./selection-preview";
import VariantsEditor from "../productos/variants-editor";

const draft: GroupDraft = {
  name: "Extras",
  description: "",
  multiple: true,
  minSelect: 0,
  maxSelect: 3,
  options: [
    { key: "a", id: "o1", name: "Shot", priceDelta: "30,1", enabled: true },
    { key: "b", name: "Crema", priceDelta: "", enabled: false },
    { key: "c", name: "Canela", priceDelta: "0", enabled: true },
  ],
};

const group = (patch: Partial<ModifierGroup> = {}): ModifierGroup => ({
  id: "g1",
  name: "Tipo de leche",
  description: null,
  multiple: false,
  minSelect: 1,
  maxSelect: 1,
  required: true,
  rule: "Elegí 1",
  position: 0,
  version: 0,
  archived: false,
  issue: null,
  options: [
    { id: "o1", name: "Entera", priceDelta: "0.00", enabled: true, soldOutToday: false, available: true, position: 0 },
    { id: "o2", name: "Almendra", priceDelta: "40.00", enabled: true, soldOutToday: true, available: false, position: 1 },
  ],
  ...patch,
});

const product = (patch: Partial<ProductDetail> = {}): ProductDetail =>
  ({
    id: "p1",
    name: "Latte",
    slug: "latte",
    description: null,
    price: "120.00",
    compareAtPrice: null,
    currency: "UYU",
    status: "ACTIVE",
    availability: "AVAILABLE",
    soldOutToday: false,
    soldOutUntil: null,
    trackStock: false,
    stockQuantity: null,
    category: null,
    position: 0,
    version: 3,
    archived: false,
    canDelete: false,
    photos: [],
    maxPhotos: 8,
    hasVariants: false,
    variants: [],
    modifierGroups: [],
    ...patch,
  }) as ProductDetail;

describe("C2.3 — variantes y adicionales en el panel", () => {
  it("precio con variantes: rango; sin variantes: precio propio", () => {
    expect(priceLabel({ price: "120.00", currency: "UYU", hasVariants: false })).toBe("$ 120");
    expect(priceLabel({ price: "120.00", currency: "UYU", hasVariants: true, priceFrom: "100.00", priceTo: "160.50" })).toBe(
      "$ 100 – $ 160,50",
    );
    expect(priceLabel({ price: "120.00", currency: "UYU", hasVariants: true, priceFrom: "100.00", priceTo: "100.00" })).toBe("$ 100");
  });

  it("reglas de grupos con los mismos textos que el backend", () => {
    expect(ruleLabel({ minSelect: 1, maxSelect: 1 })).toBe("Elegí 1");
    expect(ruleLabel({ minSelect: 0, maxSelect: 3 })).toBe("Opcional, hasta 3");
    expect(ruleLabel({ minSelect: 2, maxSelect: 4 })).toBe("Elegí entre 2 y 4");
  });

  it("valida grupos imposibles antes de mandarlos", () => {
    expect(groupDraftProblem(draft)).toBeNull();
    expect(groupDraftProblem({ ...draft, maxSelect: 4 })).toMatch(/superar/);
    expect(groupDraftProblem({ ...draft, minSelect: 4 })).toMatch(/mínimo/);
    expect(groupDraftProblem({ ...draft, multiple: false, maxSelect: 2 })).toMatch(/única/);
    expect(groupDraftProblem({ ...draft, options: [...draft.options, { key: "d", name: "shot", priceDelta: "1", enabled: true }] })).toMatch(
      /mismo nombre/,
    );
    expect(groupDraftProblem({ ...draft, options: [{ key: "a", name: "X", priceDelta: "-1", enabled: true }] })).toMatch(/no es válido/);
  });

  it("arma el cuerpo con importes como texto e IDs de opciones existentes", () => {
    expect(draftToGroupPayload(draft)).toEqual({
      name: "Extras",
      description: null,
      multiple: true,
      minSelect: 0,
      maxSelect: 3,
      options: [
        { id: "o1", name: "Shot", priceDelta: "30.10", enabled: true },
        { name: "Crema", priceDelta: "0.00", enabled: false },
        { name: "Canela", priceDelta: "0.00", enabled: true },
      ],
    });
  });

  it("selección: única reemplaza, múltiple respeta el máximo, y se puede soltar", () => {
    const single = group();
    expect(toggleOption(["o1"], single, "o2")).toEqual(["o2"]);
    expect(toggleOption(["o1"], single, "o1")).toEqual([]);
    const multi = group({ multiple: true, minSelect: 0, maxSelect: 1 + 1 });
    multi.options.push({ id: "o3", name: "Avena", priceDelta: "35.00", enabled: true, soldOutToday: false, available: true, position: 2 });
    expect(toggleOption(["o1", "o2"], multi, "o3")).toEqual(["o1", "o2"]); // máximo 2
    expect(toggleOption(["x", "o1"], multi, "o3")).toEqual(["x", "o1", "o3"]); // "x" es de otro grupo
  });

  it("vista previa: variantes y opciones agotadas no se pueden elegir", () => {
    const html = renderToStaticMarkup(
      <SelectionPreview
        product={product({
          hasVariants: true,
          variantAxis: { id: "a1", name: "Tamaño" },
          variants: [
            { id: "v1", name: "Chico", price: "100.00", sku: null, enabled: true, soldOutToday: false, trackStock: false, stockQuantity: null, available: true, position: 0, version: 0, archived: false },
            { id: "v2", name: "Grande", price: "160.00", sku: null, enabled: true, soldOutToday: true, trackStock: false, stockQuantity: null, available: false, position: 1, version: 0, archived: false },
          ],
          modifierGroups: [group()],
        })}
      />,
    );
    expect(html).toContain("Tamaño");
    expect(html).toMatch(/disabled=""[^>]*>Grande · \$ 160 · Agotado/);
    expect(html).toContain('type="radio"');
    expect(html).toMatch(/Almendra<\/span><span[^>]*>Agotado/);
    expect(html).toContain("no agrega al carrito");
  });

  it("variantes: sin activar ofrece agregarlas; con guardadas ofrece reactivarlas", () => {
    const off = renderToStaticMarkup(<VariantsEditor product={product()} onChanged={async () => undefined} onConfirm={() => undefined} />);
    expect(off).toContain("Agregar variantes");
    const stored = renderToStaticMarkup(
      <VariantsEditor
        product={product({
          variantAxis: { id: "a1", name: "Talle" },
          variants: [{ id: "v1", name: "S", price: "900.00", sku: null, enabled: true, soldOutToday: false, trackStock: false, stockQuantity: null, available: true, position: 0, version: 0, archived: false }],
        })}
        onChanged={async () => undefined}
        onConfirm={() => undefined}
      />,
    );
    expect(stored).toContain("Volver a activarlas");
    expect(stored).toContain("1 variante guardada de Talle");
  });

  it("editor de grupo: muestra en qué productos se usa", () => {
    const html = renderToStaticMarkup(
      <GroupEditor
        group={group({ usedByCount: 2, usedBy: [{ id: "p1", name: "Latte", status: "ACTIVE" }, { id: "p2", name: "Capuchino", status: "ACTIVE" }] })}
        onClose={() => undefined}
        onSaved={() => undefined}
      />,
    );
    expect(html).toContain("Lo usan 2 productos: Latte, Capuchino.");
    expect(html).toContain("Editar grupo de adicionales");
    expect(html).toContain("Elegí 1");
  });
});
