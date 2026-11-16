/**
 * C2.5 — Diseño de la tienda: opciones CERRADAS y validadas en el backend.
 *
 * El comercio elige entre presets; nunca escribe CSS, HTML, JS ni sube
 * fuentes. Lo que no está acá no existe. La web tiene un espejo de estas
 * listas (`apps/web/src/storefront/design.ts`) y un test que las compara.
 */

export const TYPOGRAPHY_KEYS = [
  'editorial',
  'modern',
  'minimal',
  'elegant',
  'warm',
] as const;
export type Typography = (typeof TYPOGRAPHY_KEYS)[number];

/** Fondos seguros: todos claros, con texto oscuro siempre legible. */
export const BACKGROUNDS = {
  cream: '#fbfaf8',
  white: '#ffffff',
  sand: '#f6f1e9',
  mist: '#f2f5f3',
  blush: '#faf4f2',
} as const;
export type Background = keyof typeof BACKGROUNDS;
export const BACKGROUND_KEYS = Object.keys(BACKGROUNDS) as Background[];

export const HERO_LAYOUTS = ['banner', 'split', 'minimal'] as const;
export const HERO_ALIGNS = ['left', 'center'] as const;
export const CARD_STYLES = ['rounded', 'minimal', 'editorial'] as const;
export const CATALOG_LAYOUTS = ['grid', 'list'] as const;
export const CATALOG_DENSITIES = ['comfortable', 'compact'] as const;

/** Secciones que el comercio puede ocultar. */
export const OPTIONAL_SECTIONS = [
  'hero',
  'featured',
  'categories',
  'about',
  'contact',
] as const;
export type OptionalSection = (typeof OPTIONAL_SECTIONS)[number];
/**
 * Siempre visibles: horarios y condiciones de entrega y retiro (incluye
 * pedido mínimo y política de cancelación). Quien compra las necesita.
 */
export const LOCKED_SECTIONS = ['hours', 'fulfillment'] as const;

export interface ThemeSettings {
  background: Background;
  typography: Typography;
  hero: {
    layout: (typeof HERO_LAYOUTS)[number];
    align: (typeof HERO_ALIGNS)[number];
  };
  cards: (typeof CARD_STYLES)[number];
  catalog: {
    layout: (typeof CATALOG_LAYOUTS)[number];
    density: (typeof CATALOG_DENSITIES)[number];
  };
  sections: Record<OptionalSection, boolean>;
}

export const DEFAULT_SETTINGS: ThemeSettings = {
  background: 'cream',
  typography: 'editorial',
  hero: { layout: 'banner', align: 'left' },
  cards: 'rounded',
  catalog: { layout: 'grid', density: 'comfortable' },
  sections: {
    hero: true,
    featured: true,
    categories: true,
    about: true,
    contact: true,
  },
};

export const MAX_FEATURED = 8;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const pick = <T extends string>(
  v: unknown,
  allowed: readonly T[],
  fallback: T,
): T => (allowed.includes(v as T) ? (v as T) : fallback);

/**
 * Lectura tolerante: lo guardado (aunque venga de una versión vieja del
 * tema o tenga basura) siempre se completa con valores válidos. Una
 * actualización de tema nunca rompe una configuración existente.
 */
export function normalizeSettings(
  input: unknown,
  defaults: ThemeSettings = DEFAULT_SETTINGS,
): ThemeSettings {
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
      density: pick(
        catalog.density,
        CATALOG_DENSITIES,
        defaults.catalog.density,
      ),
    },
    sections: Object.fromEntries(
      OPTIONAL_SECTIONS.map((k) => [
        k,
        typeof sections[k] === 'boolean' ? sections[k] : defaults.sections[k],
      ]),
    ) as Record<OptionalSection, boolean>,
  };
}

/** Escritura estricta: claves desconocidas o valores fuera de la lista se rechazan. */
export function validateSettings(
  input: unknown,
): { ok: true; value: ThemeSettings } | { ok: false; message: string } {
  const bad = (message: string) => ({ ok: false as const, message });
  if (!isObj(input)) return bad('El diseño no es válido.');
  const allowedTop = [
    'background',
    'typography',
    'hero',
    'cards',
    'catalog',
    'sections',
  ];
  const extra = Object.keys(input).find((k) => !allowedTop.includes(k));
  if (extra) return bad(`Opción de diseño desconocida: ${extra}.`);
  const s = input;
  const oneOf = (v: unknown, list: readonly string[]) =>
    typeof v === 'string' && list.includes(v);
  if (!oneOf(s.background, BACKGROUND_KEYS))
    return bad('Elegí uno de los fondos disponibles.');
  if (!oneOf(s.typography, TYPOGRAPHY_KEYS))
    return bad('Elegí una de las tipografías disponibles.');
  if (
    !isObj(s.hero) ||
    Object.keys(s.hero).some((k) => !['layout', 'align'].includes(k)) ||
    !oneOf(s.hero.layout, HERO_LAYOUTS) ||
    !oneOf(s.hero.align, HERO_ALIGNS)
  )
    return bad('La composición de la portada no es válida.');
  if (!oneOf(s.cards, CARD_STYLES))
    return bad('Elegí uno de los estilos de tarjeta.');
  if (
    !isObj(s.catalog) ||
    Object.keys(s.catalog).some((k) => !['layout', 'density'].includes(k)) ||
    !oneOf(s.catalog.layout, CATALOG_LAYOUTS) ||
    !oneOf(s.catalog.density, CATALOG_DENSITIES)
  )
    return bad('La distribución del catálogo no es válida.');
  if (!isObj(s.sections)) return bad('Las secciones no son válidas.');
  for (const k of Object.keys(s.sections)) {
    if ((LOCKED_SECTIONS as readonly string[]).includes(k))
      return bad(
        'Los horarios y las condiciones de entrega y retiro siempre se muestran.',
      );
    if (!(OPTIONAL_SECTIONS as readonly string[]).includes(k))
      return bad(`Sección desconocida: ${k}.`);
    if (typeof s.sections[k] !== 'boolean')
      return bad('Las secciones no son válidas.');
  }
  return { ok: true, value: normalizeSettings(s) };
}

// ── Contraste (WCAG 2.1) ──────────────────────────────────────────────

const HEX6 = /^#[0-9a-fA-F]{6}$/;
const HEX3 = /^#[0-9a-fA-F]{3}$/;

/** "#ABC" → "#aabbcc". Null si no es un color hex. */
export function normalizeHex(value: string | null | undefined): string | null {
  const v = value?.trim();
  if (!v) return null;
  if (HEX6.test(v)) return v.toLowerCase();
  if (HEX3.test(v))
    return `#${[...v.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  return null;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Texto oscuro que usa la tienda sobre colores claros. */
export const DARK_TEXT = '#14110f';

/**
 * Un color de marca sirve para botones y chips si:
 *  - el texto encima (blanco u oscuro, el mejor) llega a 4.5:1 (AA texto), y
 *  - el principal se distingue del fondo elegido (3:1, AA componentes).
 */
export function colorProblem(
  hex: string,
  role: 'primary' | 'secondary',
  background: Background,
): string | null {
  const best = Math.max(contrast(hex, '#ffffff'), contrast(hex, DARK_TEXT));
  if (best < 4.5) {
    return role === 'primary'
      ? 'Con el color principal, el texto de los botones no se leería bien. Probá un tono más oscuro o más claro.'
      : 'Con el color secundario, el texto encima no se leería bien. Probá un tono más oscuro o más claro.';
  }
  if (role === 'primary' && contrast(hex, BACKGROUNDS[background]) < 3) {
    return 'El color principal se confunde con el fondo: los botones no se distinguirían. Elegí un tono más intenso o cambiá el fondo.';
  }
  return null;
}
