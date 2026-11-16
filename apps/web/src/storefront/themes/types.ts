import type { ComponentType } from "react";
import type { StorefrontData, StorefrontLinks, StorefrontProductData } from "../contract";

/**
 * Contrato de un tema de tienda. Un tema SOLO recibe estos props (datos ya
 * filtrados por el backend y links resueltos en el servidor) y devuelve UI.
 * No llama a la API, no calcula precios ni decide disponibilidad. Los temas
 * son código de Flikker revisado: nunca HTML, CSS ni JS subido por un comercio.
 */
export interface HomeProps {
  data: StorefrontData;
  links: StorefrontLinks;
}

export interface ProductProps {
  data: StorefrontProductData;
  links: StorefrontLinks;
}

export interface StorefrontTheme {
  key: string;
  name: string;
  /** Versión del tema (la API migra las opciones guardadas con versiones viejas). */
  version: number;
  /** "all": cualquier tienda; "granted": solo negocios habilitados por Flikker. */
  access: "all" | "granted";
  Home: ComponentType<HomeProps>;
  Product: ComponentType<ProductProps>;
}
