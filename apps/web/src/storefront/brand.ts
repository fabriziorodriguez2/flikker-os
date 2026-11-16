/**
 * Colores de la tienda a partir de la identidad del comercio. El color del
 * comercio manda; acá solo se garantiza que el texto se lea (contraste WCAG)
 * y que nada de lo que venga de la base pueda inyectar CSS.
 */

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Neutro cálido para comercios sin color propio. */
export const FALLBACK_ACCENT = "#1f1b16";

export function safeHex(value: string | null | undefined): string | null {
  return value && HEX.test(value) ? value.toLowerCase() : null;
}

function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;
}

export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Mezcla `hex` con `toward` (0 = hex, 1 = toward). */
export function mix(hex: string, toward: string, amount: number): string {
  const a = rgb(hex);
  const b = rgb(toward);
  return toHex([0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * amount) as [number, number, number]);
}

/** Oscurece hasta llegar al contraste pedido contra `background`. */
export function readableOn(hex: string, background: string, min = 4.5): string {
  let color = hex;
  for (let i = 0; i < 20 && contrast(color, background) < min; i++) {
    color = mix(color, "#000000", 0.08);
  }
  return color;
}

export interface StoreTheme {
  /** Botones, chips activos, acentos. */
  accent: string;
  /** Texto sobre `accent`. */
  onAccent: string;
  /** Acento usable como texto sobre el fondo claro. */
  accentInk: string;
  /** Fondo suave teñido con el acento. */
  accentSoft: string;
  /** Portada sin imagen: degradado con los dos colores del comercio. */
  coverFrom: string;
  coverTo: string;
  /** C2.5 — Fondo de la página (uno de los presets seguros). */
  background: string;
  /** Superficies (tarjetas, bloques): blanco, o un tono apenas distinto si el fondo ya es blanco. */
  surface: string;
}

export const PAGE_BACKGROUND = "#fbfaf8";
const DARK = "#14110f";

export function storeTheme(
  colors: { primary: string | null; secondary: string | null },
  background: string = PAGE_BACKGROUND,
): StoreTheme {
  const bg = safeHex(background) ?? PAGE_BACKGROUND;
  let accent = safeHex(colors.primary) ?? FALLBACK_ACCENT;
  // Colores viejos (C1) que no cumplen: se oscurecen hasta que el texto de
  // los botones se lea (Diseño ya no deja guardar combinaciones así).
  const bestText = (c: string) => (contrast(c, "#ffffff") >= contrast(c, DARK) ? "#ffffff" : DARK);
  for (let i = 0; i < 20 && contrast(accent, bestText(accent)) < 4.5; i++) accent = mix(accent, "#000000", 0.08);
  const onAccent = bestText(accent);
  const secondary = safeHex(colors.secondary);
  return {
    accent,
    onAccent,
    accentInk: readableOn(accent, bg),
    accentSoft: mix(accent, bg, 0.9),
    coverFrom: mix(accent, "#000000", 0.15),
    coverTo: secondary ? mix(secondary, "#000000", 0.1) : mix(accent, "#ffffff", 0.35),
    background: bg,
    surface: bg === "#ffffff" ? "#faf9f7" : "#ffffff",
  };
}

/** Fuentes de cada preset (variables que define el layout de la tienda). */
export function fontVars(typography: string): Record<string, string> {
  const key = ["editorial", "modern", "minimal", "elegant", "warm"].includes(typography) ? typography : "editorial";
  return {
    "--sf-font-display": `var(--sf-f-${key}-d)`,
    "--sf-font-body": `var(--sf-f-${key}-b)`,
  };
}

/** Variables CSS del tema (solo colores ya validados). */
export function themeStyle(theme: StoreTheme, typography = "editorial"): Record<string, string> {
  return {
    "--sf-accent": theme.accent,
    "--sf-on-accent": theme.onAccent,
    "--sf-accent-ink": theme.accentInk,
    "--sf-accent-soft": theme.accentSoft,
    "--sf-cover-from": theme.coverFrom,
    "--sf-cover-to": theme.coverTo,
    "--sf-bg": theme.background,
    "--sf-surface": theme.surface,
    ...fontVars(typography),
  };
}

/** Iniciales para el logo cuando el comercio no tiene uno. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = (words.length > 1 ? [words[0], words[1]] : [words[0] ?? ""]).map((w) => w[0] ?? "");
  return letters.join("").toUpperCase() || "·";
}
