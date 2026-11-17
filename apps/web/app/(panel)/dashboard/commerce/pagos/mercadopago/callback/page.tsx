import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import ManagersOnly from "@/components/panel/managers-only";
import CallbackClient from "./callback-client";

/**
 * C4.1 — Vuelta del OAuth de Mercado Pago. Ruta CENTRAL del panel (la misma
 * que se registra como redirect_uri): nunca un subdominio de tienda.
 * Sin referrer: el `code` de la URL no se filtra a otros sitios.
 */
export const metadata: Metadata = { title: "Conectando Mercado Pago", referrer: "no-referrer" };

export default async function MercadoPagoCallbackPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <div className="mx-auto w-full max-w-[640px] py-8">
      <ManagersOnly what="los pagos de la tienda">
        <Suspense fallback={null}>
          <CallbackClient />
        </Suspense>
      </ManagersOnly>
    </div>
  );
}
