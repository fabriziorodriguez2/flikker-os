"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Gift, LoaderCircle, Stamp, Store } from "lucide-react";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import Switch from "@/components/ui/switch";
import { readApiError, statusLabel, type CommerceStatus } from "../../commerce/commerce-view";

export interface ModulesView {
  benefits: { enabled: boolean };
  pass: { enabled: boolean };
  commerce: { enabled: boolean; status: CommerceStatus };
}

/** Texto del estado de un módulo, en palabras del dueño. */
export function moduleStatusText(view: ModulesView) {
  return {
    benefits: view.benefits.enabled ? "Activo" : "Desactivado",
    pass: view.pass.enabled ? "Activo" : "Desactivado",
    commerce: view.commerce.enabled ? statusLabel(view.commerce.status) : "Desactivado",
  };
}

/**
 * Beneficios y Flikker Pass ya tienen su pantalla (Programa): acá se ve su
 * estado y se va a configurarlos, sin duplicar controles. Commerce se
 * prende y apaga acá; apagarlo no borra nada.
 */
export default function ModulesClient() {
  const router = useRouter();
  const [view, setView] = useState<ModulesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);

  useEffect(() => {
    void fetch("/api/proxy/modules", { cache: "no-store" }).then(async (response) => {
      if (response.ok) setView((await response.json()) as ModulesView);
      else setError(await readApiError(response));
    });
  }, []);

  async function setCommerce(enabled: boolean) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/proxy/modules/commerce/${enabled ? "enable" : "disable"}`, { method: "POST" });
      if (!response.ok) throw new Error(await readApiError(response));
      setView((await response.json()) as ModulesView);
      setConfirmOff(false);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }

  if (!view) {
    return error ? (
      <p role="alert" className="text-sm text-[color:var(--panel-danger-text)]">{error}</p>
    ) : (
      <div className="flex justify-center py-10">
        <LoaderCircle className="h-5 w-5 animate-spin text-[color:var(--panel-accent)]" aria-label="Cargando" />
      </div>
    );
  }

  const text = moduleStatusText(view);
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <ModuleCard icon={Gift} title="Beneficios" status={text.benefits} description="Premios y ofertas para bienvenida, promociones y reactivación.">
        <Link href="/dashboard/programa" className={LINK}>Configurar en Programa</Link>
      </ModuleCard>
      <ModuleCard icon={Stamp} title="Flikker Pass" status={text.pass} description="Tarjeta de sellos: tus clientes suman en cada visita y canjean una recompensa.">
        <Link href="/dashboard/programa" className={LINK}>Configurar en Programa</Link>
      </ModuleCard>
      <ModuleCard icon={Store} title="Flikker Commerce" status={text.commerce} description="Tu tienda online con pedidos, entregas y compras conectadas a tu programa.">
        <div className="grid gap-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-[color:var(--panel-text-secondary)]">
              {view.commerce.enabled ? "Activado" : "Desactivado"}
            </span>
            <Switch
              checked={view.commerce.enabled}
              disabled={busy}
              label={view.commerce.enabled ? "Desactivar Flikker Commerce" : "Activar Flikker Commerce"}
              onCheckedChange={() => (view.commerce.enabled ? setConfirmOff(true) : void setCommerce(true))}
            />
          </div>
          {confirmOff ? (
            <div role="alertdialog" aria-label="Confirmar desactivación" className="grid gap-2 rounded-[var(--panel-radius-control)] bg-[color:var(--panel-surface-subtle)] p-3 text-sm">
              <p className="text-[color:var(--panel-text)]">
                Se apaga la tienda online. Tu configuración, zonas y datos quedan guardados para cuando la vuelvas a activar. El resto de Flikker no cambia.
              </p>
              <div className="flex gap-2">
                <Button size="sm" variant="danger" loading={busy} onClick={() => void setCommerce(false)}>Desactivar</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmOff(false)}>Cancelar</Button>
              </div>
            </div>
          ) : null}
          {view.commerce.enabled ? (
            <Link href="/dashboard/commerce" className={LINK}>Ir a tu tienda</Link>
          ) : null}
        </div>
      </ModuleCard>
      {error ? (
        <p role="alert" className="text-sm text-[color:var(--panel-danger-text)] lg:col-span-3">{error}</p>
      ) : null}
    </div>
  );
}

function ModuleCard({
  icon: Icon,
  title,
  status,
  description,
  children,
}: {
  icon: typeof Gift;
  title: string;
  status: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-[12px] bg-[color:var(--panel-accent-soft)] text-[color:var(--panel-accent)]">
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
        <span className="rounded-full bg-[color:var(--panel-surface-muted)] px-2.5 py-1 text-[11px] font-semibold text-[color:var(--panel-text-secondary)]">
          {status}
        </span>
      </div>
      <h2 className="text-[15px] font-semibold text-[color:var(--panel-text)]">{title}</h2>
      <p className="text-sm leading-6 text-[color:var(--panel-text-secondary)]">{description}</p>
      <div className="mt-auto pt-1">{children}</div>
    </Card>
  );
}

const LINK = "text-sm font-semibold text-[color:var(--panel-accent)] hover:underline";
