import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import ManagersOnly from "@/components/panel/managers-only";
import CommerceSubnav from "../_catalogo/commerce-subnav";
import LoyaltyClient from "./loyalty-client";

/** Commerce → Fidelización (C5.1): sellos de Flikker Pass por compras online. */
export default async function CommerceLoyaltyPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <div className="mx-auto w-full max-w-[1230px] space-y-5">
      <CommerceSubnav />
      <ManagersOnly what="la fidelización de la tienda">
        <LoyaltyClient />
      </ManagersOnly>
    </div>
  );
}
