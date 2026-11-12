import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import ManagersOnly from "@/components/panel/managers-only";
import CommerceClient from "./commerce-client";

/** Tienda online (Flikker Commerce): presentación, configuración o administración. */
export default async function CommercePage() {
  const session = await getSession();
  if (!session) redirect("/login");

  return (
    <div className="mx-auto w-full max-w-[1230px] space-y-7">
      <ManagersOnly what="la tienda online">
        <CommerceClient />
      </ManagersOnly>
    </div>
  );
}
