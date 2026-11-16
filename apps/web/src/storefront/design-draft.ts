import { safeHex } from "./brand";
import type { StorefrontData, StorefrontProductData, StorefrontStore } from "./contract";
import { MAX_FEATURED, normalizeSettings } from "./design";

/**
 * C2.5 — Cambios en edición (todavía no guardados) que el editor de Diseño
 * manda a la vista previa. Nunca viajan a la API ni a la tienda pública:
 * solo existen en la pestaña del dueño.
 */
export const DRAFT_MESSAGE = "flikker:design-draft";
export const READY_MESSAGE = "flikker:preview-ready";

export interface DesignDraft {
  themeKey: string;
  settings: unknown;
  /** Valores efectivos (el editor ya resolvió los de respaldo del negocio). */
  identity: {
    name: string;
    description: string | null;
    primaryColor: string | null;
    secondaryColor: string | null;
    /** Data URI de la portada en edición; null = sin portada. */
    coverImageUrl: string | null;
  };
  featuredIds: string[];
}

export function isDraftMessage(value: unknown): value is { type: string; draft: DesignDraft } {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { type?: unknown; draft?: unknown };
  if (v.type !== DRAFT_MESSAGE || typeof v.draft !== "object" || v.draft === null) return false;
  const d = v.draft as Partial<DesignDraft>;
  return (
    typeof d.themeKey === "string" &&
    typeof d.identity === "object" &&
    d.identity !== null &&
    typeof d.identity.name === "string" &&
    Array.isArray(d.featuredIds)
  );
}

function draftStore(store: StorefrontStore, draft: DesignDraft): StorefrontStore {
  const cover = draft.identity.coverImageUrl;
  return {
    ...store,
    name: draft.identity.name.trim() || store.name,
    description: draft.identity.description?.trim() || null,
    colors: { primary: safeHex(draft.identity.primaryColor), secondary: safeHex(draft.identity.secondaryColor) },
    // Solo imágenes del propio dueño (data URI de su archivo); nada externo.
    cover: cover && /^data:image\/(png|jpeg|webp);base64,/.test(cover) ? { url: cover } : null,
  };
}

/** La tienda con los cambios en edición aplicados (opciones normalizadas, como en la API). */
export function applyDraft(data: StorefrontData, draft: DesignDraft): StorefrontData {
  const byId = new Map(data.products.map((p) => [p.id, p]));
  return {
    ...data,
    store: draftStore(data.store, draft),
    design: { theme: { key: draft.themeKey, version: data.design.theme.version }, settings: normalizeSettings(draft.settings) },
    // Destacados en edición: solo productos que la tienda ya muestra.
    featured: draft.featuredIds
      .map((id) => byId.get(id))
      .filter((p): p is NonNullable<typeof p> => Boolean(p))
      .slice(0, MAX_FEATURED),
  };
}

export function applyDraftToProduct(data: StorefrontProductData, draft: DesignDraft): StorefrontProductData {
  return {
    ...data,
    store: draftStore(data.store, draft),
    design: { theme: { key: draft.themeKey, version: data.design.theme.version }, settings: normalizeSettings(draft.settings) },
  };
}
