import { DEFAULT_SETTINGS } from "@/src/storefront/design";
import {
  changedIdentity,
  designChanged,
  draftFrom,
  draftProblems,
  featuredChanged,
  isDirty,
  moveId,
  previewDraft,
  resetToDefaults,
  savePayload,
  type DesignResponse,
} from "./design-state";

const saved: DesignResponse = {
  version: 3,
  updatedAt: null,
  theme: { key: "standard", name: "Estándar", version: 1 },
  themeFallback: false,
  availableThemes: [{ key: "standard", name: "Estándar", description: "", version: 1, custom: false, defaults: DEFAULT_SETTINGS }],
  settings: { ...DEFAULT_SETTINGS, cards: "minimal" },
  identity: {
    publicName: "Café",
    description: null,
    primaryColor: "#2E5E4E",
    secondaryColor: null,
    coverImageUrl: null,
    fallbackName: "Café del negocio",
    fallbackDescription: "Descripción del negocio",
  },
  featured: [
    { id: "a", name: "A", status: "ACTIVE", hiddenReason: null, thumbnailUrl: null },
    { id: "b", name: "B", status: "ACTIVE", hiddenReason: null, thumbnailUrl: null },
  ],
  limits: { maxFeatured: 8, maxCoverBytes: 2_500_000 },
};

describe("editor de Diseño: guardado y cambios sin guardar", () => {
  const base = draftFrom(saved);

  it("recupera lo guardado y arranca sin cambios", () => {
    expect(base).toMatchObject({ themeKey: "standard", settings: { cards: "minimal" }, featuredIds: ["a", "b"] });
    expect(base.identity.primaryColor).toBe("#2e5e4e");
    expect(isDirty(base, base)).toBe(false);
  });

  it("detecta cambios y manda solo la identidad que cambió", () => {
    const d = { ...base, identity: { ...base.identity, description: "Nueva", publicName: " Café " } };
    expect(changedIdentity(base, d)).toEqual({ description: "Nueva" });
    expect(designChanged(base, d)).toBe(true);
    expect(savePayload(3, base, d)).toEqual({ version: 3, themeKey: "standard", settings: base.settings, identity: { description: "Nueva" } });
    // Solo opciones: no viaja identidad.
    const opts = { ...base, settings: { ...base.settings, background: "white" as const } };
    expect(savePayload(3, base, opts)).not.toHaveProperty("identity");
    // Destacados: cambio aparte (otro endpoint), también cuenta como sin guardar.
    const fav = { ...base, featuredIds: moveId(base.featuredIds, 1, 0) };
    expect(fav.featuredIds).toEqual(["b", "a"]);
    expect(featuredChanged(base, fav)).toBe(true);
    expect(designChanged(base, fav)).toBe(false);
    expect(isDirty(base, fav)).toBe(true);
  });

  it("no deja guardar colores ilegibles ni textos largos", () => {
    expect(draftProblems({ ...base, identity: { ...base.identity, primaryColor: "#777777" } }).primaryColor).toMatch(/no se leería/);
    expect(
      draftProblems({ ...base, settings: { ...base.settings, background: "white" }, identity: { ...base.identity, primaryColor: "#fff1a8" } })
        .primaryColor,
    ).toMatch(/fondo/);
    expect(draftProblems({ ...base, identity: { ...base.identity, publicName: "x".repeat(81) } }).publicName).toBeDefined();
    expect(draftProblems(base)).toEqual({});
  });

  it("restaurar predeterminado solo cambia las opciones de diseño", () => {
    const changed = { ...base, identity: { ...base.identity, description: "Mía" } };
    const r = resetToDefaults(changed, DEFAULT_SETTINGS);
    expect(r.settings).toEqual(DEFAULT_SETTINGS);
    expect(r.identity.description).toBe("Mía");
    expect(r.featuredIds).toEqual(["a", "b"]);
  });

  it("la vista previa recibe la identidad efectiva (con los respaldos del negocio)", () => {
    const p = previewDraft({ ...base, identity: { ...base.identity, publicName: "", description: null } }, saved);
    expect(p.identity.name).toBe("Café del negocio");
    expect(p.identity.description).toBe("Descripción del negocio");
  });
});
