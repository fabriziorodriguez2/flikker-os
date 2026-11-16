import StoreHome from "./standard/store-home";
import ProductView from "./standard/product-view";
import type { StorefrontTheme } from "./types";

/**
 * Registro de temas. Hoy hay uno: la tienda estándar. Los temas a medida
 * (servicio de Flikker, C2.5+) se suman acá como código revisado que cumple
 * el mismo contrato (`HomeProps` / `ProductProps`). El comercio nunca sube
 * código: como mucho, Flikker le asigna una clave de tema.
 */
const THEMES: Record<string, StorefrontTheme> = {
  standard: { key: "standard", name: "Estándar", Home: StoreHome, Product: ProductView },
};

export const DEFAULT_THEME_KEY = "standard";

/** Una clave desconocida (o ninguna) cae en la tienda estándar. */
export function getStorefrontTheme(key?: string | null): StorefrontTheme {
  return (key && Object.prototype.hasOwnProperty.call(THEMES, key) ? THEMES[key] : null) ?? THEMES[DEFAULT_THEME_KEY];
}

export function themeKeys(): string[] {
  return Object.keys(THEMES);
}
