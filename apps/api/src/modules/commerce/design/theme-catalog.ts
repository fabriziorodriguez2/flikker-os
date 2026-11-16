import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  type ThemeSettings,
} from './design-rules';

/**
 * C2.5 — Temas que existen (su código vive en
 * `apps/web/src/storefront/themes`, un test compara las claves).
 *
 *  - `all`: cualquier comercio puede usarlo (el estándar).
 *  - `granted`: tema a medida; solo los negocios con un permiso vigente en
 *    `commerce_theme_grants`. Lo otorga un administrador de Flikker.
 *
 * Cada tema tiene una versión. Las opciones guardadas recuerdan con qué
 * versión se guardaron y `migrate` las lleva a la actual: actualizar un
 * tema nunca rompe la configuración de una tienda.
 */
export interface ThemeEntry {
  key: string;
  name: string;
  description: string;
  version: number;
  access: 'all' | 'granted';
  /** Valores iniciales propios del tema (sobre los generales). */
  defaults: ThemeSettings;
  migrate: (settings: unknown, fromVersion: number) => unknown;
}

const identity = (s: unknown) => s;

export const STANDARD_THEME_KEY = 'standard';

export const THEME_CATALOG: readonly ThemeEntry[] = [
  {
    key: STANDARD_THEME_KEY,
    name: 'Estándar',
    description: 'La tienda de Flikker, configurable con tu marca.',
    version: 1,
    access: 'all',
    defaults: DEFAULT_SETTINGS,
    migrate: identity,
  },
  {
    key: 'atelier',
    name: 'Atelier',
    description:
      'Ejemplo de tema a medida: portada editorial centrada y catálogo en columnas amplias. Solo para negocios habilitados.',
    version: 1,
    access: 'granted',
    defaults: {
      ...DEFAULT_SETTINGS,
      typography: 'elegant',
      background: 'white',
      cards: 'editorial',
      hero: { layout: 'banner', align: 'center' },
    },
    migrate: identity,
  },
];

export function findTheme(key: string | null | undefined): ThemeEntry | null {
  return THEME_CATALOG.find((t) => t.key === key) ?? null;
}

/** Temas que un negocio puede usar hoy (el estándar siempre). */
export function availableThemes(grantedKeys: Iterable<string>): ThemeEntry[] {
  const granted = new Set(grantedKeys);
  return THEME_CATALOG.filter((t) => t.access === 'all' || granted.has(t.key));
}

/**
 * Tema efectivo de una tienda: el elegido si existe y sigue habilitado; si
 * no (tema retirado o permiso revocado), el estándar. Las opciones se
 * migran desde la versión guardada y se completan con los valores del tema.
 */
export function resolveTheme(
  store: { themeKey: string; themeVersion: number; themeSettings: unknown },
  grantedKeys: Iterable<string>,
): { theme: ThemeEntry; settings: ThemeSettings; fallback: boolean } {
  const wanted = findTheme(store.themeKey);
  const allowed = availableThemes(grantedKeys);
  const theme =
    wanted && allowed.some((t) => t.key === wanted.key)
      ? wanted
      : (findTheme(STANDARD_THEME_KEY) as ThemeEntry);
  const fallback = theme.key !== store.themeKey;
  const migrated =
    !fallback && store.themeVersion < theme.version
      ? theme.migrate(store.themeSettings, store.themeVersion)
      : store.themeSettings;
  return {
    theme,
    settings: normalizeSettings(migrated, theme.defaults),
    fallback,
  };
}
