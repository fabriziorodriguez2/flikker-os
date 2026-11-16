import { Suspense } from "react";
import type { StorefrontData, StorefrontLinks } from "../contract";
import StoreShell from "../themes/standard/store-shell";
import CheckoutView from "./checkout-view";

/**
 * C3.2 — Checkout dentro del marco de la tienda (colores, tipografía y
 * fondo del comercio, para cualquier tema). En la vista previa es una
 * demostración: valida todo y nunca crea pedidos ni cobra.
 */
export default function CheckoutPage({ data, links }: { data: StorefrontData; links: StorefrontLinks }) {
  return (
    <StoreShell store={data.store} design={data.design} links={links} preview={data.preview} ordering={data.ordering}>
      <Suspense fallback={null}>
        <CheckoutView store={data.store} links={links} />
      </Suspense>
    </StoreShell>
  );
}
