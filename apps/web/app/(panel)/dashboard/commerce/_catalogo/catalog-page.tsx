import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import ManagersOnly from "@/components/panel/managers-only";
import CommerceSubnav from "./commerce-subnav";

/** Marco común de las pantallas del catálogo (solo dueños y administradores). */
export default async function CatalogPage({ children }: { children: ReactNode }) {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <div className="mx-auto w-full max-w-[1230px] space-y-5">
      <ManagersOnly what="la tienda online">
        <CommerceSubnav />
        {children}
      </ManagersOnly>
    </div>
  );
}
