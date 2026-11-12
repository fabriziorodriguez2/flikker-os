import { moduleStatusText } from "./modules-client";

describe("Configuración → Módulos", () => {
  it("cada módulo con su estado, independiente de los otros", () => {
    expect(
      moduleStatusText({
        benefits: { enabled: true },
        pass: { enabled: false },
        commerce: { enabled: true, status: "CONFIGURED_UNPUBLISHED" },
      }),
    ).toEqual({
      benefits: "Activo",
      pass: "Desactivado",
      commerce: "Configurada · Pendiente de publicación",
    });
  });

  it("Commerce desactivado no muestra el estado previo guardado", () => {
    expect(
      moduleStatusText({
        benefits: { enabled: true },
        pass: { enabled: true },
        commerce: { enabled: false, status: "DISABLED" },
      }).commerce,
    ).toBe("Desactivado");
  });
});
