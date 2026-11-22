"use client";

import Link from "next/link";
import { Eye } from "lucide-react";
import { usePathname } from "next/navigation";
import { useIsOwnerOrAdmin } from "@/app/(panel)/role-context";

const TABS = [
  { href: "/dashboard/commerce", label: "Tienda", exact: true },
  { href: "/dashboard/commerce/pedidos", label: "Pedidos", everyone: true },
  { href: "/dashboard/commerce/productos", label: "Productos" },
  { href: "/dashboard/commerce/categorias", label: "Categorías" },
  { href: "/dashboard/commerce/adicionales", label: "Adicionales" },
  { href: "/dashboard/commerce/diseno", label: "Diseño" },
  { href: "/dashboard/commerce/pagos", label: "Pagos" },
  { href: "/dashboard/commerce/fidelizacion", label: "Fidelización" },
];

/** Navegación interna de Commerce, con acceso a la vista previa de la tienda. */
export default function CommerceSubnav() {
  const pathname = usePathname() ?? "";
  const canManage = useIsOwnerOrAdmin();
  const tabs = canManage ? TABS : TABS.filter((t) => "everyone" in t && t.everyone);
  return (
    <div className="flex items-end gap-3">
    <nav aria-label="Secciones de la tienda" className="-mx-1 min-w-0 flex-1 overflow-x-auto">
      <ul className="flex min-w-max gap-1 border-b border-[color:var(--panel-border)] px-1">
        {tabs.map((tab) => {
          const active = "exact" in tab && tab.exact ? pathname === tab.href : pathname.startsWith(tab.href);
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={`-mb-px inline-flex h-10 items-center border-b-2 px-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] ${
                  active
                    ? "border-[color:var(--panel-accent)] text-[color:var(--panel-text)]"
                    : "border-transparent text-[color:var(--panel-text-muted)] hover:text-[color:var(--panel-text)]"
                }`}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
      {canManage ? (
      <Link
        href="/dashboard/commerce/vista-previa"
        aria-current={pathname.startsWith("/dashboard/commerce/vista-previa") ? "page" : undefined}
        className="mb-1 inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] px-3 text-sm font-semibold text-[color:var(--panel-text)] hover:border-[color:var(--panel-border-strong)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]"
      >
        <Eye className="h-4 w-4" aria-hidden="true" />
        <span className="hidden sm:inline">Vista previa de mi tienda</span>
        <span className="sm:hidden">Vista previa</span>
      </Link>
      ) : null}
    </div>
  );
}
