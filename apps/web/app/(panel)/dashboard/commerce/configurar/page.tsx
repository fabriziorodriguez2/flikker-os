import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import ManagersOnly from "@/components/panel/managers-only";
import SetupWizard from "./setup-wizard";

/** Onboarding de la tienda online: retomable, con autoguardado. */
export default async function CommerceSetupPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  return (
    <div className="mx-auto w-full max-w-[1230px]">
      <ManagersOnly what="la tienda online">
        <Suspense fallback={null}>
          <SetupWizard />
        </Suspense>
      </ManagersOnly>
    </div>
  );
}
