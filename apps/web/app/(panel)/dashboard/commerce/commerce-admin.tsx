import Link from "next/link";
import { CircleAlert, Eye, Pencil } from "lucide-react";
import Card from "@/components/ui/card";
import { statusLabel, type CommerceView } from "./commerce-view";

/**
 * Administración de una tienda ya configurada. En C1 nunca está operativa:
 * se muestra "Pendiente de publicación" con los motivos reales, y todo se
 * puede editar sin repetir el onboarding.
 */
export default function CommerceAdmin({ view }: { view: CommerceView }) {
  return (
    <div className="space-y-5">
      <Card className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[color:var(--panel-text-muted)]">
            Estado de la tienda
          </p>
          <p className="mt-1 text-base font-semibold text-[color:var(--panel-text)]">
            {statusLabel(view.status)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
        <Link
          href="/dashboard/commerce/vista-previa"
          className="inline-flex h-9 items-center gap-2 rounded-[var(--panel-radius-control)] bg-[color:var(--panel-accent)] px-3.5 text-sm font-semibold text-white hover:opacity-90"
        >
          <Eye className="h-4 w-4" aria-hidden="true" />
          Vista previa de mi tienda
        </Link>
        <Link
          href="/dashboard/commerce/configurar"
          className="inline-flex h-9 items-center gap-2 rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] px-3.5 text-sm font-semibold text-[color:var(--panel-text)] hover:border-[color:var(--panel-border-strong)]"
        >
          <Pencil className="h-4 w-4" aria-hidden="true" />
          Editar configuración
        </Link>
        </div>
      </Card>

      <Card variant="muted">
        <div className="flex items-start gap-3">
          <CircleAlert
            className="mt-0.5 h-5 w-5 shrink-0 text-[color:var(--panel-warning-text)]"
            aria-hidden="true"
          />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">
              Todavía no recibe pedidos
            </h2>
            <ul className="mt-2 space-y-1 text-sm text-[color:var(--panel-text-secondary)]">
              {view.publication.blockers.map((blocker) => (
                <li key={blocker.code}>{blocker.message}</li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-[color:var(--panel-text-muted)]">
              Podés desactivar la tienda online cuando quieras desde{" "}
              <Link href="/dashboard/settings/modulos" className="font-semibold text-[color:var(--panel-accent)] hover:underline">
                Configuración → Módulos
              </Link>
              . No se borra nada.
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
