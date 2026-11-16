import type { ReactNode } from "react";
import {
  Bricolage_Grotesque,
  Cormorant_Garamond,
  Figtree,
  Fraunces,
  Instrument_Sans,
  Inter,
  Jost,
  Manrope,
  Space_Grotesk,
} from "next/font/google";
import "@/src/storefront/themes/standard/standard.css";

/**
 * Las 5 combinaciones tipográficas de la tienda (C2.5). Lista cerrada: el
 * comercio elige un preset, nunca sube fuentes. `preload: false`: el
 * navegador descarga solo la combinación que la tienda usa de verdad.
 */
// next/font exige opciones literales en cada llamada (sin spread).

// Editorial
const editorialD = Fraunces({ subsets: ["latin"], display: "swap", preload: false, variable: "--sf-f-editorial-d", weight: ["500", "600"] });
const editorialB = Instrument_Sans({ subsets: ["latin"], display: "swap", preload: false, variable: "--sf-f-editorial-b", weight: ["400", "500", "600"] });
// Moderno
const modernD = Space_Grotesk({ subsets: ["latin"], display: "swap", preload: false, variable: "--sf-f-modern-d", weight: ["500", "600"] });
const modernB = Inter({ subsets: ["latin"], display: "swap", preload: false, variable: "--sf-f-modern-b", weight: ["400", "500", "600"] });
// Minimalista (una sola familia)
const minimal = Manrope({ subsets: ["latin"], display: "swap", preload: false, variable: "--sf-f-minimal-d", weight: ["400", "500", "600", "700"] });
// Elegante
const elegantD = Cormorant_Garamond({ subsets: ["latin"], display: "swap", preload: false, variable: "--sf-f-elegant-d", weight: ["500", "600"] });
const elegantB = Jost({ subsets: ["latin"], display: "swap", preload: false, variable: "--sf-f-elegant-b", weight: ["400", "500", "600"] });
// Cercano y cálido
const warmD = Bricolage_Grotesque({ subsets: ["latin"], display: "swap", preload: false, variable: "--sf-f-warm-d", weight: ["500", "600"] });
const warmB = Figtree({ subsets: ["latin"], display: "swap", preload: false, variable: "--sf-f-warm-b", weight: ["400", "500", "600"] });

const fontClasses = [editorialD, editorialB, modernD, modernB, minimal, elegantD, elegantB, warmD, warmB]
  .map((f) => f.variable)
  .join(" ");

/**
 * Grupo de la tienda online (pública y vista previa): sin el layout ni la
 * sesión del panel. Cada página decide sus metadatos (y el noindex).
 */
export default function StorefrontLayout({ children }: { children: ReactNode }) {
  return (
    <div
      className={`${fontClasses} flex flex-1 flex-col`}
      // Minimalista usa la misma familia para títulos y texto.
      style={{ ["--sf-f-minimal-b" as string]: "var(--sf-f-minimal-d)" }}
    >
      {children}
    </div>
  );
}
