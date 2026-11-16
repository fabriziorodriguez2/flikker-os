import type { ReactNode } from "react";
import { Fraunces, Instrument_Sans } from "next/font/google";
import "@/src/storefront/themes/standard/standard.css";

/** Tipografía de la tienda estándar (títulos editoriales, interfaz limpia). */
const display = Fraunces({
  variable: "--sf-font-display",
  subsets: ["latin"],
  weight: ["500", "600"],
  display: "swap",
});

const body = Instrument_Sans({
  variable: "--sf-font-body",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  display: "swap",
});

/**
 * Grupo de la tienda online (pública y vista previa): sin el layout ni la
 * sesión del panel. Cada página decide sus metadatos (y el noindex).
 */
export default function StorefrontLayout({ children }: { children: ReactNode }) {
  return <div className={`${display.variable} ${body.variable} flex flex-1 flex-col`}>{children}</div>;
}
