import { emptySearchMessage, needsConfirmation, qualityLabel, type GeocodeResult } from "./address-search";

const base: GeocodeResult = {
  label: "Avenida Brasil 2800, Montevideo",
  lat: -34.9105,
  lng: -56.1505,
  addressLine: "Avenida Brasil 2800",
  city: "Montevideo",
  region: "Montevideo",
  country: "UY",
  precision: "EXACT",
  kind: "ADDRESS",
  neighborhood: { id: "mvd-1", name: "Pocitos" },
  neighborhoodConsistent: true,
};

describe("C2.0 — resultados de búsqueda en pantalla", () => {
  it("exacta y coherente: se usa sin confirmar", () => {
    expect(needsConfirmation(base)).toBe(false);
    expect(qualityLabel(base)).toBe("Dirección exacta");
  });

  it("aproximada, esquina o barrio contradictorio: hay que confirmar el pin", () => {
    expect(needsConfirmation({ ...base, precision: "APPROXIMATE" })).toBe(true);
    expect(qualityLabel({ ...base, precision: "APPROXIMATE" })).toBe("Aproximada: confirmá el pin");
    const corner = { ...base, precision: "APPROXIMATE" as const, kind: "INTERSECTION" as const };
    expect(needsConfirmation(corner)).toBe(true);
    expect(qualityLabel(corner)).toBe("Esquina aproximada: confirmá el pin");
    expect(needsConfirmation({ ...base, neighborhoodConsistent: false })).toBe(true);
    expect(qualityLabel({ ...base, neighborhoodConsistent: false })).toBe("El barrio no coincide: revisá el pin");
  });

  it("sin precisión informada (proveedor viejo): se confirma", () => {
    expect(needsConfirmation({ ...base, precision: undefined })).toBe(true);
  });

  it("mensajes cuando no hay nada usable (nunca se ofrece el centro de la ciudad)", () => {
    expect(emptySearchMessage({ provider: "geoapify", intersectionUnresolved: true })).toContain("esquina");
    expect(emptySearchMessage({ provider: "geoapify" })).toContain("número de puerta");
    expect(emptySearchMessage({ provider: "geoapify", limitReached: true })).toContain("límite");
    expect(emptySearchMessage({ provider: "none" })).toContain("no está disponible");
  });
});
