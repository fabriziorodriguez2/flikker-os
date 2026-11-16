import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  availabilityBadge,
  draftToPayload,
  EMPTY_DRAFT,
  formatMoney,
  moveItem,
  normalizePrice,
  photoProblem,
  productToDraft,
  validateDraft,
  type CatalogProduct,
  type MediaItem,
} from "./catalog-format";
import ConfirmDialog from "./confirm-dialog";
import { RoleProvider } from "@/app/(panel)/role-context";
import PhotoManager from "../productos/photo-manager";

jest.mock("next/navigation", () => ({ usePathname: () => "/dashboard/commerce/productos/abc" }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const CommerceSubnav = require("./commerce-subnav").default as () => React.ReactElement;

describe("C2.2 — catálogo en el panel", () => {
  describe("precios (mismo criterio que el backend, sin floats)", () => {
    it.each([
      ["350", "350.00"],
      ["350,5", "350.50"],
      [" 1200.99 ", "1200.99"],
      ["0", "0.00"],
      ["10000000", "10000000.00"],
    ])("%j → %s", (input, expected) => expect(normalizePrice(input)).toBe(expected));

    it.each([["-1"], ["1.999"], ["1e3"], ["abc"], [""], ["10000000.01"], ["12."]])("rechaza %j", (input) =>
      expect(normalizePrice(input)).toBeNull(),
    );

    it("formatea con separador de miles sin redondear", () => {
      expect(formatMoney("1234.50", "UYU")).toBe("$ 1.234,50");
      expect(formatMoney("350.00", "UYU")).toBe("$ 350");
      expect(formatMoney("0.30", "USD")).toBe("US$ 0,30");
    });
  });

  it("valida el formulario y arma el cuerpo con importes como texto", () => {
    expect(validateDraft(EMPTY_DRAFT)).toEqual({ name: "Poné un nombre.", price: "Poné un precio." });
    const draft = { ...EMPTY_DRAFT, name: " Pizza ", price: "400", compareAtPrice: "350" };
    expect(validateDraft(draft).compareAtPrice).toBe("Tiene que ser mayor que el precio actual.");
    expect(validateDraft({ ...draft, compareAtPrice: "", trackStock: true, stockQuantity: "" }).stockQuantity).toBeTruthy();
    const payload = draftToPayload({ ...draft, compareAtPrice: "450,5", trackStock: true, stockQuantity: "3" });
    expect(payload).toEqual({
      name: "Pizza",
      description: null,
      price: "400.00",
      compareAtPrice: "450.50",
      categoryId: null,
      trackStock: true,
      stockQuantity: 3,
    });
    expect(typeof payload.price).toBe("string");
  });

  it("una categoría archivada no se preselecciona al editar", () => {
    const p = {
      name: "X",
      description: null,
      price: "10.00",
      compareAtPrice: null,
      trackStock: false,
      stockQuantity: null,
      category: { id: "c1", name: "Vieja", visible: true, archived: true },
    } as unknown as CatalogProduct;
    expect(productToDraft(p)).toMatchObject({ price: "10,00", categoryId: "" });
  });

  it("estados con textos claros", () => {
    expect(availabilityBadge("AVAILABLE")).toEqual({ label: "A la venta", tone: "success" });
    expect(availabilityBadge("SOLD_OUT").label).toBe("Agotado");
    expect(availabilityBadge("INACTIVE").label).toBe("Pausado");
    expect(availabilityBadge("DRAFT").label).toBe("Borrador");
  });

  it("reordena sin mutar y valida archivos antes de subir", () => {
    const list = ["a", "b", "c"];
    expect(moveItem(list, 2, 0)).toEqual(["c", "a", "b"]);
    expect(list).toEqual(["a", "b", "c"]);
    expect(moveItem(list, 0, 5)).toBe(list);
    expect(photoProblem({ type: "image/gif", size: 10 }, 100)).toMatch(/JPG/);
    expect(photoProblem({ type: "image/jpeg", size: 200 }, 100)).toMatch(/pesa/);
    expect(photoProblem({ type: "image/webp", size: 50 }, 100)).toBeNull();
  });

  it("fotos: con 8 no ofrece agregar más y marca la principal", () => {
    const media = (i: number): MediaItem => ({
      id: `m${i}`,
      status: "READY",
      position: i,
      urls: { thumb: `t${i}`, sm: `s${i}` },
      rejectionReason: null,
    });
    const render = (n: number) =>
      renderToStaticMarkup(
        <PhotoManager
          productId="p1"
          initial={Array.from({ length: n }, (_, i) => media(i))}
          maxPhotos={8}
          maxBytes={10 * 1024 * 1024}
          onError={() => undefined}
          onAskRemove={() => undefined}
        />,
      );
    const full = render(8);
    expect(full).toContain("8/8");
    expect(full).not.toContain("Agregar fotos");
    expect(full.match(/Principal/g)).toHaveLength(1);
    // Ordenar también desde el teclado (botones con nombre accesible).
    expect(full).toContain('aria-label="Hacer principal"');
    expect(full).toContain('aria-label="Mover antes"');
    const some = render(2);
    expect(some).toContain("Agregar fotos");
    expect(some).toContain("arrastralas");
  });

  it("confirmación: Cancelar tiene el foco y el texto explica qué pasa", () => {
    const html = renderToStaticMarkup(
      <ConfirmDialog
        request={{ title: "¿Archivar?", description: "No se borra nada.", confirmLabel: "Archivar", onConfirm: () => undefined }}
        busy={false}
        onConfirm={() => undefined}
        onCancel={() => undefined}
      />,
    );
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain("No se borra nada.");
    expect(renderToStaticMarkup(
      <ConfirmDialog request={null} busy={false} onConfirm={() => undefined} onCancel={() => undefined} />,
    )).toBe("");
  });

  it("sub-navegación: Productos activo dentro de un producto", () => {
    const html = renderToStaticMarkup(
      <RoleProvider role="OWNER">
        <CommerceSubnav />
      </RoleProvider>,
    );
    expect(html).toMatch(/aria-current="page"[^>]*>Productos</);
    expect(html).toContain("Categorías");
    expect(html).toContain("Pedidos");
  });

  it("sub-navegación: un operador solo ve Pedidos (sin catálogo ni vista previa)", () => {
    const html = renderToStaticMarkup(
      <RoleProvider role="OPERATOR">
        <CommerceSubnav />
      </RoleProvider>,
    );
    expect(html).toContain("Pedidos");
    expect(html).not.toContain("Categorías");
    expect(html).not.toContain("Vista previa");
  });
});
