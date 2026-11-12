import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import SettingsTabs from "@/components/panel/settings-tabs";
import ManagersOnly from "@/components/panel/managers-only";
import PageHeader from "@/components/ui/page-header";
import ModulesClient from "./modules-client";

/** Configuración → Módulos: qué partes de Flikker usa el negocio. */
export default async function ModulesSettingsPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  return (
    <div className="mx-auto w-full max-w-[1230px] space-y-7">
      <PageHeader title="Configuración" subtitle="Elegí qué partes de Flikker usa tu negocio." />
      <SettingsTabs />
      <ManagersOnly what="los módulos">
        <ModulesClient />
      </ManagersOnly>
    </div>
  );
}
