import type { DesignDraft } from "@/src/storefront/design-draft";
import { colorProblem, normalizeSettings, type ThemeSettings } from "@/src/storefront/design";

/**
 * Estado del editor de Diseño (C2.5), sin React: se testea solo.
 *  - `saved`: lo que devolvió la API (la configuración guardada).
 *  - `draft`: lo que el dueño está editando (vive solo en esta pestaña).
 * Guardar manda UNA escritura con lo que cambió; nada se guarda mientras
 * se elige un color o una opción.
 */

export interface DesignIdentity {
  publicName: string | null;
  description: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  coverImageUrl: string | null;
}

export interface DesignResponse {
  version: number;
  updatedAt: string | null;
  theme: { key: string; name: string; version: number };
  themeFallback: boolean;
  availableThemes: { key: string; name: string; description: string; version: number; custom: boolean; defaults: ThemeSettings }[];
  settings: ThemeSettings;
  identity: DesignIdentity & { fallbackName: string; fallbackDescription: string | null };
  featured: { id: string; name: string; status: string; hiddenReason: string | null; thumbnailUrl: string | null }[];
  limits: { maxFeatured: number; maxCoverBytes: number };
}

export interface EditorDraft {
  themeKey: string;
  settings: ThemeSettings;
  identity: DesignIdentity;
  featuredIds: string[];
}

export function draftFrom(saved: DesignResponse): EditorDraft {
  return {
    themeKey: saved.theme.key,
    settings: normalizeSettings(saved.settings),
    identity: {
      publicName: saved.identity.publicName,
      description: saved.identity.description,
      primaryColor: saved.identity.primaryColor?.toLowerCase() ?? null,
      secondaryColor: saved.identity.secondaryColor?.toLowerCase() ?? null,
      coverImageUrl: saved.identity.coverImageUrl,
    },
    featuredIds: saved.featured.map((f) => f.id),
  };
}

const IDENTITY_KEYS: (keyof DesignIdentity)[] = ["publicName", "description", "primaryColor", "secondaryColor", "coverImageUrl"];

const norm = (v: string | null) => (v?.trim() ? v.trim() : null);

/** Campos de identidad que cambiaron (solo esos se mandan: se editan también en la configuración inicial). */
export function changedIdentity(saved: EditorDraft, draft: EditorDraft): Partial<DesignIdentity> {
  const out: Partial<DesignIdentity> = {};
  for (const k of IDENTITY_KEYS) {
    if (norm(saved.identity[k]) !== norm(draft.identity[k])) out[k] = norm(draft.identity[k]);
  }
  return out;
}

export function designChanged(saved: EditorDraft, draft: EditorDraft): boolean {
  return (
    saved.themeKey !== draft.themeKey ||
    JSON.stringify(saved.settings) !== JSON.stringify(draft.settings) ||
    Object.keys(changedIdentity(saved, draft)).length > 0
  );
}

export function featuredChanged(saved: EditorDraft, draft: EditorDraft): boolean {
  return saved.featuredIds.join(",") !== draft.featuredIds.join(",");
}

export function isDirty(saved: EditorDraft, draft: EditorDraft): boolean {
  return designChanged(saved, draft) || featuredChanged(saved, draft);
}

export function savePayload(version: number, saved: EditorDraft, draft: EditorDraft) {
  const identity = changedIdentity(saved, draft);
  return {
    version,
    themeKey: draft.themeKey,
    settings: draft.settings,
    ...(Object.keys(identity).length ? { identity } : {}),
  };
}

/** Problemas que impiden guardar (los mismos que valida la API). */
export function draftProblems(draft: EditorDraft): { primaryColor?: string; secondaryColor?: string; publicName?: string; description?: string } {
  const out: Record<string, string> = {};
  const p = draft.identity.primaryColor;
  const s = draft.identity.secondaryColor;
  if (p) {
    const issue = colorProblem(p, "primary", draft.settings.background);
    if (issue) out.primaryColor = issue;
  }
  if (s) {
    const issue = colorProblem(s, "secondary", draft.settings.background);
    if (issue) out.secondaryColor = issue;
  }
  if ((draft.identity.publicName ?? "").trim().length > 80) out.publicName = "Hasta 80 caracteres.";
  if ((draft.identity.description ?? "").trim().length > 400) out.description = "Hasta 400 caracteres.";
  return out;
}

/** Restaurar el diseño predeterminado del tema: opciones por defecto; la identidad y los destacados no se tocan. */
export function resetToDefaults(draft: EditorDraft, defaults: ThemeSettings): EditorDraft {
  return { ...draft, settings: normalizeSettings(defaults) };
}

/** Lo que recibe la vista previa (identidad ya resuelta con los respaldos del negocio). */
export function previewDraft(draft: EditorDraft, saved: DesignResponse): DesignDraft {
  return {
    themeKey: draft.themeKey,
    settings: draft.settings,
    identity: {
      name: norm(draft.identity.publicName) ?? saved.identity.fallbackName,
      description: norm(draft.identity.description) ?? saved.identity.fallbackDescription,
      primaryColor: draft.identity.primaryColor,
      secondaryColor: draft.identity.secondaryColor,
      coverImageUrl: draft.identity.coverImageUrl,
    },
    featuredIds: draft.featuredIds,
  };
}

export function moveId(ids: string[], from: number, to: number): string[] {
  if (to < 0 || to >= ids.length) return ids;
  const next = [...ids];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
