import { contrast } from "./brand";

/**
 * C2.5 — Opciones de diseño (espejo de
 * `apps/api/src/modules/commerce/design/design-rules.ts`; un test compara
 * las listas). La API es la autoridad: acá solo se usan para el editor, la
 * vista previa en vivo y para leer de forma tolerante lo guardado.
 */

export const TYPOGRAPHY_KEYS = ["editorial", "modern", "minimal", "elegant", "warm"] as const;
export type Typography = (typeof TYPOGRAPHY_KEYS)[number];

export const BACKGROUNDS = {
  cream: "#fbfaf8",
  white: "#ffffff",
  sand: "#f6f1e9",
  mist: "#f2f5f3",
  blush: "#faf4f2",
} as const;
export type Background = keyof typeof BACKGROUNDS;
export const BACKGROUND_KEYS = Object.keys(BACKGROUNDS) as Background[];

export const HERO_LAYOUTS = ["banner", "split", "minimal"] as const;
export const HERO_ALIGNS = ["left", "center"] as const;
export const CARD_STYLES = ["rounded", "minimal", "editorial"] as const;
export const CATALOG_LAYOUTS = ["grid", "list"] as const;
export const CATALOG_DENSITIES = ["comfortable", "compact"] as const;
export const OPTIONAL_SECTIONS = ["hero", "featured", "categories", "about", "contact"] as const;
export type OptionalSection = (typeof OPTIONAL_SECTIONS)[number];
export const LOCKED_SECTIONS = ["hours", "fulfillment"] as const;

export interface ThemeSettings {
  background: Background;
  typography: Typography;
  hero: { layout: (typeof HERO_LAYOUTS)[number]; align: (typeof HERO_ALIGNS)[number] };
  cards: (typeof CARD_STYLES)[number];
  catalog: { layout: (typeof CATALOG_LAYOUTS)[number]; density: (typeof CATALOG_DENSITIES)[number] };
  sections: Record<OptionalSection, boolean>;
}

export const DEFAULT_SETTINGS: ThemeSettings = {
  background: "cream",
  typography: "editorial",
  hero: { layout: "banner", align: "left" },
  cards: "rounded",
  catalog: { layout: "grid", density: "comfortable" },
  sections: { hero: true, featured: true, categories: true, about: true, contact: true },
};

export const MAX_FEATURED = 8;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback;

/** Lectura tolerante: siempre devuelve un diseño completo y válido. */
export function normalizeSettings(input: unknown, defaults: ThemeSettings = DEFAULT_SETTINGS): ThemeSettings {
  const s = isObj(input) ? input : {};
  const hero = isObj(s.hero) ? s.hero : {};
  const catalog = isObj(s.catalog) ? s.catalog : {};
  const sections = isObj(s.sections) ? s.sections : {};
  return {
    background: pick(s.background, BACKGROUND_KEYS, defaults.background),
    typography: pick(s.typography, TYPOGRAPHY_KEYS, defaults.typography),
    hero: {
      layout: pick(hero.layout, HERO_LAYOUTS, defaults.hero.layout),
      align: pick(hero.align, HERO_ALIGNS, defaults.hero.align),
    },
    cards: pick(s.cards, CARD_STYLES, defaults.cards),
    catalog: {
      layout: pick(catalog.layout, CATALOG_LAYOUTS, defaults.catalog.layout),
      density: pick(catalog.density, CATALOG_DENSITIES, defaults.catalog.density),
    },
    sections: Object.fromEntries(
      OPTIONAL_SECTIONS.map((k) => [k, typeof sections[k] === "boolean" ? (sections[k] as boolean) : defaults.sections[k]]),
    ) as Record<OptionalSection, boolean>,
  };
}

const DARK_TEXT = "#14110f";

/** Mismas reglas que la API: texto de botones 4.5:1 y principal distinguible del fondo (3:1). */
export function colorProblem(hex: string, role: "primary" | "secondary", background: Background): string | null {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return "Usá un color en formato #RRGGBB.";
  const best = Math.max(contrast(hex, "#ffffff"), contrast(hex, DARK_TEXT));
  if (best < 4.5) {
    return role === "primary"
      ? "Con este color, el texto de los botones no se leería bien. Probá un tono más oscuro o más claro."
      : "Con este color, el texto encima no se leería bien. Probá un tono más oscuro o más claro.";
  }
  if (role === "primary" && contrast(hex, BACKGROUNDS[background]) < 3) {
    return "Se confunde con el fondo: los botones no se distinguirían. Elegí un tono más intenso o cambiá el fondo.";
  }
  return null;
}

// ── Textos del editor ──

export const TYPOGRAPHY_LABELS: Record<Typography, { name: string; hint: string }> = {
  editorial: { name: "Editorial", hint: "Títulos con serif clásica, como una revista." },
  modern: { name: "Moderno", hint: "Geométrica y directa, con carácter." },
  minimal: { name: "Minimalista", hint: "Una sola familia limpia y silenciosa." },
  elegant: { name: "Elegante", hint: "Serif refinada para marcas premium." },
  warm: { name: "Cercano y cálido", hint: "Redondeada y amable, para el barrio." },
};

export const BACKGROUND_LABELS: Record<Background, string> = {
  cream: "Crema",
  white: "Blanco",
  sand: "Arena",
  mist: "Bruma",
  blush: "Rosado suave",
};

export const HERO_LAYOUT_LABELS = { banner: "Banner", split: "Dividida", minimal: "Mínima" } as const;
export const HERO_ALIGN_LABELS = { left: "Izquierda", center: "Centrada" } as const;
export const CARD_LABELS = {
  rounded: { name: "Redondeado", hint: "Fotos con bordes suaves." },
  minimal: { name: "Minimalista", hint: "Recto, liviano, sin adornos." },
  editorial: { name: "Editorial", hint: "Fotos altas y nombres protagonistas." },
} as const;
export const CATALOG_LAYOUT_LABELS = { grid: "Cuadrícula", list: "Lista" } as const;
export const DENSITY_LABELS = { comfortable: "Amplia", compact: "Compacta" } as const;
export const SECTION_LABELS: Record<OptionalSection | (typeof LOCKED_SECTIONS)[number], string> = {
  hero: "Portada",
  featured: "Productos destacados",
  categories: "Categorías",
  about: "Descripción del negocio",
  contact: "Contacto",
  hours: "Horarios",
  fulfillment: "Retiro y delivery",
};
