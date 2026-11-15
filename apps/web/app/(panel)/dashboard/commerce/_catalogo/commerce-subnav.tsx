"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/dashboard/commerce", label: "Tienda", exact: true },
  { href: "/dashboard/commerce/productos", label: "Productos" },
  { href: "/dashboard/commerce/categorias", label: "Categorías" },
  { href: "/dashboard/commerce/adicionales", label: "Adicionales" },
];

/** Navegación interna de Commerce: tienda, productos y categorías. */
export default function CommerceSubnav() {
  const pathname = usePathname() ?? "";
  return (
    <nav aria-label="Secciones de la tienda" className="-mx-1 overflow-x-auto">
      <ul className="flex min-w-max gap-1 border-b border-[color:var(--panel-border)] px-1">
        {TABS.map((tab) => {
          const active = tab.exact ? pathname === tab.href : pathname.startsWith(tab.href);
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
  );
}
