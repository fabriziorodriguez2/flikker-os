"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  Copy,
  ImageOff,
  LoaderCircle,
  MoreHorizontal,
  Package,
  Plus,
  Search,
} from "lucide-react";
import Badge from "@/components/ui/badge";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import EmptyState from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import Switch from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { CATALOG, commerceRequest } from "../_catalogo/catalog-api";
import {
  availabilityBadge,
  formatMoney,
  priceLabel,
  type CatalogCategory,
  type CatalogProduct,
  type ProductPage,
} from "../_catalogo/catalog-format";
import ConfirmDialog, { type ConfirmRequest } from "../_catalogo/confirm-dialog";
import { SELECT_CLASS } from "../_catalogo/select-class";

type Filter = "ALL" | "AVAILABLE" | "SOLD_OUT" | "INACTIVE" | "DRAFT" | "ARCHIVED";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "ALL", label: "Todos" },
  { value: "AVAILABLE", label: "A la venta" },
  { value: "SOLD_OUT", label: "Agotados" },
  { value: "INACTIVE", label: "Pausados" },
  { value: "DRAFT", label: "Borradores" },
  { value: "ARCHIVED", label: "Archivados" },
];
const SORTS = [
  { value: "position", label: "Orden de la tienda" },
  { value: "name", label: "Nombre (A-Z)" },
  { value: "price-asc", label: "Precio: menor a mayor" },
  { value: "price-desc", label: "Precio: mayor a menor" },
  { value: "updated", label: "Editados recientemente" },
];

export default function ProductsClient() {
  const router = useRouter();
  const toast = useToast();
  const [page, setPage] = useState<ProductPage | null>(null);
  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("ALL");
  const [categoryId, setCategoryId] = useState("");
  const [sort, setSort] = useState("position");
  const [pageNo, setPageNo] = useState(1);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [confirming, setConfirming] = useState(false);

  // La búsqueda espera a que el dueño deje de tipear.
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
      setPageNo(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const qs = useMemo(() => {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    params.set("status", filter);
    if (categoryId) params.set("categoryId", categoryId);
    const [s, dir] = sort.split("-");
    params.set("sort", s);
    if (dir) params.set("dir", dir);
    params.set("page", String(pageNo));
    params.set("pageSize", "50");
    return params.toString();
  }, [query, filter, categoryId, sort, pageNo]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [products, cats] = await Promise.all([
        commerceRequest<ProductPage>(`${CATALOG}/products?${qs}`),
        commerceRequest<CatalogCategory[]>(`${CATALOG}/categories`),
      ]);
      setPage(products);
      setCategories(cats);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No pudimos cargar tus productos.");
    }
  }, [qs]);

  useEffect(() => {
    void load();
  }, [load]);

  function replace(updated: CatalogProduct) {
    setPage((current) =>
      current
        ? {
            ...current,
            items: current.items.map((p) =>
              p.id === updated.id ? { ...p, ...updated, thumbnailUrl: p.thumbnailUrl, photoCount: p.photoCount } : p,
            ),
          }
        : current,
    );
  }

  async function quick(product: CatalogProduct, path: string, body: unknown, message: string) {
    setBusyId(product.id);
    try {
      const updated = await commerceRequest<CatalogProduct>(`${CATALOG}/products/${product.id}/${path}`, {
        method: "POST",
        body,
      });
      replace(updated);
      toast.success(message);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo guardar.");
    } finally {
      setBusyId(null);
    }
  }

  async function duplicate(product: CatalogProduct) {
    setBusyId(product.id);
    try {
      const res = await commerceRequest<{ product: CatalogProduct; photosCopied: number; photosFailed: boolean }>(
        `${CATALOG}/products/${product.id}/duplicate`,
        { method: "POST" },
      );
      if (res.photosFailed) toast.warning(`Duplicado como borrador, pero se copiaron solo ${res.photosCopied} fotos.`);
      else toast.success("Duplicado como borrador.");
      router.push(`/dashboard/commerce/productos/${res.product.id}`);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo duplicar.");
      setBusyId(null);
    }
  }

  function askArchive(product: CatalogProduct) {
    setConfirm({
      title: `¿Archivar "${product.name}"?`,
      description:
        "Deja de mostrarse y no se puede vender. No se borra: lo encontrás en Archivados y podés restaurarlo cuando quieras.",
      confirmLabel: "Archivar",
      onConfirm: async () => {
        await commerceRequest(`${CATALOG}/products/${product.id}/archive`, { method: "POST" });
        toast.success("Producto archivado.");
        await load();
      },
    });
  }

  async function runConfirm() {
    if (!confirm) return;
    setConfirming(true);
    try {
      await confirm.onConfirm();
      setConfirm(null);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo completar.");
    } finally {
      setConfirming(false);
    }
  }

  const filtersActive = Boolean(query || categoryId || filter !== "ALL");
  const atLimit = page ? page.total >= page.limits.maxProducts && filter === "ALL" && !filtersActive : false;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-[color:var(--panel-text)]">Productos</h1>
          <p className="mt-1 text-sm text-[color:var(--panel-text-muted)]">
            Lo que vas a vender en tu tienda online. Los borradores y pausados no se muestran.
          </p>
        </div>
        <Link
          href="/dashboard/commerce/productos/nuevo"
          aria-disabled={atLimit}
          className={`inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-[var(--panel-radius-control)] bg-[color:var(--panel-accent)] px-4 text-sm font-semibold text-white hover:bg-[color:var(--panel-accent-hover)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] ${atLimit ? "pointer-events-none opacity-50" : ""}`}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Agregar producto
        </Link>
      </div>

      {page && (page.total > 0 || filtersActive) ? (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
          <label className="relative block">
            <span className="sr-only">Buscar productos</span>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[color:var(--panel-text-muted)]"
              aria-hidden="true"
            />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nombre" className="pl-9" />
          </label>
          <select
            aria-label="Estado"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value as Filter);
              setPageNo(1);
            }}
            className={SELECT_CLASS}
          >
            {FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Categoría"
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
              setPageNo(1);
            }}
            className={SELECT_CLASS}
          >
            <option value="">Todas las categorías</option>
            <option value="none">Sin categoría</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select aria-label="Ordenar" value={sort} onChange={(e) => setSort(e.target.value)} className={SELECT_CLASS}>
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {error ? (
        <Card className="text-center">
          <p className="text-sm font-semibold text-[color:var(--panel-text)]">{error}</p>
          {error.includes("Activá") ? (
            <Link
              href="/dashboard/commerce"
              className="mt-3 inline-block text-sm font-semibold text-[color:var(--panel-accent)] hover:underline"
            >
              Ir a la tienda online
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => void load()}
              className="mt-3 text-sm font-semibold text-[color:var(--panel-accent)] hover:underline"
            >
              Reintentar
            </button>
          )}
        </Card>
      ) : !page ? (
        <div className="flex justify-center py-16" aria-live="polite">
          <LoaderCircle className="h-6 w-6 animate-spin text-[color:var(--panel-accent)]" aria-label="Cargando productos" />
        </div>
      ) : page.items.length === 0 ? (
        filtersActive ? (
          <EmptyState
            icon={Search}
            title="Nada por acá"
            description="Ningún producto coincide con la búsqueda o los filtros."
            ctaLabel="Limpiar filtros"
            onCta={() => {
              setQ("");
              setFilter("ALL");
              setCategoryId("");
            }}
          />
        ) : (
          <EmptyState
            icon={Package}
            title="Cargá tu primer producto"
            description="Con nombre y precio alcanza para empezar. Las fotos, la categoría y el stock los podés sumar ahora o después."
            ctaLabel="Agregar producto"
            onCta={() => router.push("/dashboard/commerce/productos/nuevo")}
          />
        )
      ) : (
        <>
          <ul className="divide-y divide-[color:var(--panel-border)] rounded-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)]">
            {page.items.map((p) => (
              <ProductRow
                key={p.id}
                product={p}
                busy={busyId === p.id}
                onToggleActive={() =>
                  void quick(
                    p,
                    "status",
                    { status: p.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" },
                    p.status === "ACTIVE" ? "Producto pausado." : "Producto a la venta.",
                  )
                }
                onToggleSoldOut={() =>
                  void quick(
                    p,
                    "sold-out",
                    { soldOut: !p.soldOutToday },
                    p.soldOutToday ? "Disponible de nuevo." : "Marcado como agotado hasta mañana.",
                  )
                }
                onDuplicate={() => void duplicate(p)}
                onArchive={() => askArchive(p)}
                onRestore={() => void quick(p, "restore", undefined, "Producto restaurado (queda pausado).").then(load)}
              />
            ))}
          </ul>
          <div className="flex items-center justify-between text-sm text-[color:var(--panel-text-muted)]">
            <span>
              {page.total} {page.total === 1 ? "producto" : "productos"}
              {filter === "ALL" && !filtersActive ? ` de ${page.limits.maxProducts} posibles` : ""}
            </span>
            {page.total > page.pageSize ? (
              <div className="flex gap-2">
                <Button size="sm" disabled={pageNo <= 1} onClick={() => setPageNo((n) => n - 1)}>
                  Anterior
                </Button>
                <Button
                  size="sm"
                  disabled={pageNo * page.pageSize >= page.total}
                  onClick={() => setPageNo((n) => n + 1)}
                >
                  Siguiente
                </Button>
              </div>
            ) : null}
          </div>
        </>
      )}

      <ConfirmDialog
        request={confirm}
        busy={confirming}
        onConfirm={() => void runConfirm()}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}

function ProductRow({
  product: p,
  busy,
  onToggleActive,
  onToggleSoldOut,
  onDuplicate,
  onArchive,
  onRestore,
}: {
  product: CatalogProduct;
  busy: boolean;
  onToggleActive: () => void;
  onToggleSoldOut: () => void;
  onDuplicate: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  const badge = availabilityBadge(p.availability);
  const [menu, setMenu] = useState(false);
  const href = `/dashboard/commerce/productos/${p.id}`;
  return (
    <li className="flex items-center gap-3 px-3 py-3 sm:px-4">
      <Link href={href} className="shrink-0" tabIndex={-1} aria-hidden="true">
        {p.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- URL firmada de vida corta
          <img src={p.thumbnailUrl} alt="" className="h-14 w-14 rounded-[10px] object-cover" />
        ) : (
          <span className="flex h-14 w-14 items-center justify-center rounded-[10px] bg-[color:var(--panel-surface-muted)] text-[color:var(--panel-text-muted)]">
            <ImageOff className="h-5 w-5" />
          </span>
        )}
      </Link>
      <div className="min-w-0 flex-1">
        <Link
          href={href}
          className="block truncate text-sm font-semibold text-[color:var(--panel-text)] hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]"
        >
          {p.name}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[color:var(--panel-text-muted)]">
          <span className="font-semibold text-[color:var(--panel-text)]">{priceLabel(p)}</span>
          {p.compareAtPrice && !p.hasVariants ? <s>{formatMoney(p.compareAtPrice, p.currency)}</s> : null}
          <span aria-hidden="true" className="hidden sm:inline">·</span>
          <span className="max-w-full truncate">{p.category?.name ?? "Sin categoría"}</span>
          {p.hasVariants ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{p.variantCount} {p.variantCount === 1 ? "variante" : "variantes"}</span>
            </>
          ) : null}
          {p.trackStock && !p.hasVariants ? (
            <>
              <span aria-hidden="true">·</span>
              <span>Stock {p.stockQuantity}</span>
            </>
          ) : null}
          <Badge tone={badge.tone}>{badge.label}</Badge>
          {p.issues?.length ? (
            <span className="text-[color:var(--panel-warning-text)]" title={p.issues.join(" ")}>
              Revisá la configuración
            </span>
          ) : null}
        </div>
      </div>

      {p.archived ? (
        <Button size="sm" onClick={onRestore} loading={busy}>
          <ArchiveRestore className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Restaurar
        </Button>
      ) : (
        <div className="flex items-center gap-1 sm:gap-3">
          {p.status === "ACTIVE" ? (
            // En el celular va en el menú "…", para dejarle lugar al nombre.
            <span className="hidden sm:block">
              <Button
                size="sm"
                variant="ghost"
                onClick={onToggleSoldOut}
                disabled={busy}
                title={p.soldOutToday ? "Volver a ofrecerlo hoy" : "Se vuelve a ofrecer solo a la medianoche"}
              >
                {p.soldOutToday ? "Hay de nuevo" : "Agotado hoy"}
              </Button>
            </span>
          ) : null}
          <Switch
            checked={p.status === "ACTIVE"}
            onCheckedChange={onToggleActive}
            disabled={busy}
            label={p.status === "ACTIVE" ? `Pausar ${p.name}` : `Poner a la venta ${p.name}`}
          />
          <div className="relative">
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Más acciones para ${p.name}`}
              aria-expanded={menu}
              onClick={() => setMenu((m) => !m)}
              disabled={busy}
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </Button>
            {menu ? (
              <div
                role="menu"
                onMouseLeave={() => setMenu(false)}
                className="absolute right-0 z-20 mt-1 w-48 overflow-hidden rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] py-1 shadow-lg"
              >
                {p.status === "ACTIVE" ? (
                  <MenuItem
                    className="sm:hidden"
                    onClick={() => {
                      setMenu(false);
                      onToggleSoldOut();
                    }}
                  >
                    {p.soldOutToday ? "Hay de nuevo" : "Agotado hoy"}
                  </MenuItem>
                ) : null}
                <MenuItem
                  onClick={() => {
                    setMenu(false);
                    onDuplicate();
                  }}
                >
                  <Copy className="h-4 w-4" aria-hidden="true" /> Duplicar
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    setMenu(false);
                    onArchive();
                  }}
                >
                  <Archive className="h-4 w-4" aria-hidden="true" /> Archivar
                </MenuItem>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </li>
  );
}

function MenuItem({
  children,
  onClick,
  className = "",
}: {
  children: React.ReactNode;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-[color:var(--panel-text)] hover:bg-[color:var(--panel-surface-muted)] focus-visible:bg-[color:var(--panel-surface-muted)] focus-visible:outline-none ${className}`}
    >
      {children}
    </button>
  );
}
