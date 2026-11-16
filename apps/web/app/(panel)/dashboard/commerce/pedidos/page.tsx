import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import CommerceSubnav from "../_catalogo/commerce-subnav";
import OrdersClient from "./orders-client";

/**
 * Commerce → Pedidos (C3.3). La usa quien atiende: dueño, administradores,
 * operadores (y visualizadores, solo lectura). Qué puede hacer cada rol lo
 * decide la API; la pantalla solo muestra lo que la API permite.
 */
export default async function OrdersPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <div className="mx-auto w-full max-w-[1230px] space-y-5">
      <CommerceSubnav />
      <Suspense fallback={<div className="h-64 animate-pulse rounded-[16px] bg-black/[0.04]" aria-busy="true" aria-label="Cargando pedidos" />}>
        <OrdersClient />
      </Suspense>
    </div>
  );
}
