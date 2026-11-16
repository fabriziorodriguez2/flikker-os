import AtelierHome from "./atelier/atelier-home";
import ProductView from "./standard/product-view";
import StoreHome from "./standard/store-home";
import type { StorefrontTheme } from "./types";

/**
 * Registro de temas (C2.5). Cada tema es código de Flikker, revisado y con
 * tests: recibe el mismo contrato (`HomeProps`/`ProductProps`) y reutiliza
 * los componentes del estándar que necesite. El comercio nunca sube código.
 *
 * Quién puede usar cada tema lo decide la API (`theme-catalog.ts` +
 * permisos por negocio): acá solo se elige cómo dibujarlo. Las claves y
 * versiones tienen que coincidir con las de la API (un test lo controla).
 */
const THEMES: Record<string, StorefrontTheme> = {
  standard: { key: "standard", name: "Estándar", version: 1, access: "all", Home: StoreHome, Product: ProductView },
  atelier: { key: "atelier", name: "Atelier", version: 1, access: "granted", Home: AtelierHome, Product: ProductView },
};

export const DEFAULT_THEME_KEY = "standard";

/** Una clave desconocida (o ninguna) cae en la tienda estándar. */
export function getStorefrontTheme(key?: string | null): StorefrontTheme {
  return (key && Object.prototype.hasOwnProperty.call(THEMES, key) ? THEMES[key] : null) ?? THEMES[DEFAULT_THEME_KEY];
}

export function themeKeys(): string[] {
  return Object.keys(THEMES);
}

export function themeEntries(): StorefrontTheme[] {
  return Object.values(THEMES);
}
