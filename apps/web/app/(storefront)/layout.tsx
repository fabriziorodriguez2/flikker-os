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
const common = { subsets: ["latin"] as ["latin"], display: "swap" as const, preload: false };

// Editorial
const editorialD = Fraunces({ ...common, variable: "--sf-f-editorial-d", weight: ["500", "600"] });
const editorialB = Instrument_Sans({ ...common, variable: "--sf-f-editorial-b", weight: ["400", "500", "600"] });
// Moderno
const modernD = Space_Grotesk({ ...common, variable: "--sf-f-modern-d", weight: ["500", "600"] });
const modernB = Inter({ ...common, variable: "--sf-f-modern-b", weight: ["400", "500", "600"] });
// Minimalista (una sola familia)
const minimal = Manrope({ ...common, variable: "--sf-f-minimal-d", weight: ["400", "500", "600", "700"] });
// Elegante
const elegantD = Cormorant_Garamond({ ...common, variable: "--sf-f-elegant-d", weight: ["500", "600"] });
const elegantB = Jost({ ...common, variable: "--sf-f-elegant-b", weight: ["400", "500", "600"] });
// Cercano y cálido
const warmD = Bricolage_Grotesque({ ...common, variable: "--sf-f-warm-d", weight: ["500", "600"] });
const warmB = Figtree({ ...common, variable: "--sf-f-warm-b", weight: ["400", "500", "600"] });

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
