import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import ManagersOnly from "@/components/panel/managers-only";
import CommerceSubnav from "../_catalogo/commerce-subnav";
import PaymentsClient from "./payments-client";

/** Commerce → Pagos (C4.1): efectivo y vinculación de Mercado Pago. */
export default async function CommercePaymentsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <div className="mx-auto w-full max-w-[1230px] space-y-5">
      <CommerceSubnav />
      <ManagersOnly what="los pagos de la tienda">
        <PaymentsClient />
      </ManagersOnly>
    </div>
  );
}
