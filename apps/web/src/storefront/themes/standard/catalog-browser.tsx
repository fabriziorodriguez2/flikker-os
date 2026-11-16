"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Search, X } from "lucide-react";
import type { StorefrontCategory, StorefrontLinks, StorefrontProductCard } from "../../contract";
import { DEFAULT_SETTINGS, type ThemeSettings } from "../../design";
import { catalogSections, filterProducts } from "../../format";
import ProductCard from "./product-card";

/**
 * Catálogo navegable: buscar, filtrar por categoría y recorrer secciones.
 * Todo en el navegador sobre los productos que ya mandó el servidor (sin
 * pedidos extra). La búsqueda y la categoría quedan en la URL (`?q=`,
 * `?categoria=`) para compartir o volver atrás.
 */
export default function CatalogBrowser({
  categories: allCategories,
  products,
  links,
  settings = DEFAULT_SETTINGS,
}: {
  categories: StorefrontCategory[];
  products: StorefrontProductCard[];
  links: StorefrontLinks;
  /** C2.5 — estilo de tarjeta, distribución, densidad y si se muestran categorías. */
  settings?: ThemeSettings;
}) {
  // Sin la sección de categorías: un solo listado, sin chips ni títulos por categoría.
  const showCategories = settings.sections.categories;
  const categories = useMemo(() => (showCategories ? allCategories : []), [showCategories, allCategories]);
  const compact = settings.catalog.density === "compact";
  const list = settings.catalog.layout === "list";
  const gridClass = list
    ? "mt-2 grid grid-cols-1 gap-x-10 lg:grid-cols-2"
    : compact
      ? "mt-4 grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-4 lg:grid-cols-5"
      : "mt-5 grid grid-cols-2 gap-x-3 gap-y-7 sm:grid-cols-3 sm:gap-x-5 lg:grid-cols-4";
  // Estado inicial desde la URL: igual en el servidor y en el navegador.
  const params = useSearchParams();
  const [query, setQuery] = useState(() => (params?.get("q") ?? "").slice(0, 80));
  const [categorySlug, setCategorySlug] = useState<string | null>(() => {
    const c = params?.get("categoria") ?? null;
    return c && categories.some((x) => x.slug === c) ? c : null;
  });
  const first = useRef(true);

  useEffect(() => {
    // La primera vez la URL ya refleja el estado: no se toca.
    if (first.current) {
      first.current = false;
      return;
    }
    const url = new URL(window.location.href);
    if (query.trim()) url.searchParams.set("q", query.trim());
    else url.searchParams.delete("q");
    if (categorySlug) url.searchParams.set("categoria", categorySlug);
    else url.searchParams.delete("categoria");
    window.history.replaceState(window.history.state, "", url);
  }, [query, categorySlug]);

  const category = categories.find((c) => c.slug === categorySlug) ?? null;
  const filtered = useMemo(
    () => filterProducts(products, query, category?.id ?? null),
    [products, query, category],
  );
  const sections = useMemo(() => catalogSections(categories, filtered), [categories, filtered]);
  const searching = query.trim().length > 0;

  return (
    <section aria-labelledby="catalogo" className="mx-auto mt-10 max-w-[1200px] px-4 sm:px-6">
      <h2 id="catalogo" className="sr-only">
        Catálogo
      </h2>
      <div className="sticky top-16 z-20 -mx-4 border-b border-black/[0.06] bg-[var(--sf-bg)]/90 px-4 pb-3 pt-3 backdrop-blur-md sm:-mx-6 sm:px-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <label className="relative flex min-w-0 items-center md:w-72 md:shrink-0">
            <span className="sr-only">Buscar productos</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 h-4 w-4 text-[#6b645c]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value.slice(0, 80))}
              placeholder="Buscar en la tienda"
              autoComplete="off"
              className="h-11 w-full rounded-full bg-[var(--sf-surface)] pl-10 pr-10 text-[15px] text-[#1a1714] ring-1 ring-black/[0.08] placeholder:text-[#a39a90] focus:outline-none focus:ring-2 focus:ring-[var(--sf-accent)] [&::-webkit-search-cancel-button]:hidden"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Borrar búsqueda"
                className="absolute right-2 flex h-7 w-7 items-center justify-center rounded-full text-[#6b645c] hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : null}
          </label>
          {categories.length > 1 ? (
            <div className="sf-scroll -mx-4 min-w-0 overflow-x-auto px-4 md:mx-0 md:px-0" role="group" aria-label="Categorías">
              <div className="flex w-max gap-2">
                {[{ slug: null as string | null, name: "Todo" }, ...categories].map((c) => {
                  const active = categorySlug === c.slug;
                  return (
                    <button
                      key={c.slug ?? "todo"}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCategorySlug(c.slug)}
                      className={`h-9 shrink-0 rounded-full px-4 text-[13.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-2 ${
                        active
                          ? "bg-[var(--sf-accent)] text-[var(--sf-on-accent)]"
                          : "bg-[var(--sf-surface)] text-[#3b352e] ring-1 ring-black/[0.08] hover:bg-black/[0.03]"
                      }`}
                    >
                      {c.name}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <p aria-live="polite" className="sr-only">
        {searching || category ? `${filtered.length} ${filtered.length === 1 ? "producto" : "productos"}` : ""}
      </p>

      {filtered.length === 0 ? (
        <div className="py-20 text-center">
          <p className="sf-display text-[22px] font-semibold">No encontramos productos</p>
          <p className="mt-2 text-[14.5px] text-[#6b645c]">
            {searching ? `Nada coincide con “${query.trim()}”.` : "Esta categoría todavía no tiene productos."}
          </p>
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setCategorySlug(null);
            }}
            className="mt-5 rounded-full bg-[var(--sf-surface)] px-5 py-2.5 text-[14px] font-semibold ring-1 ring-black/[0.1] hover:bg-black/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]"
          >
            Ver todo
          </button>
        </div>
      ) : (
        <div className={compact ? "space-y-9 pt-6" : "space-y-12 pt-8"}>
          {sections.map((s, sectionIndex) => (
            <section key={s.id} aria-labelledby={`cat-${s.slug}`} className="scroll-mt-40">
              <div className="flex items-baseline justify-between gap-4">
                <h3
                  id={`cat-${s.slug}`}
                  className="sf-display text-[24px] font-semibold tracking-[-0.02em] sm:text-[28px]"
                >
                  {s.name}
                </h3>
                <span className="shrink-0 text-[13px] tabular-nums text-[#6b645c]">{s.products.length}</span>
              </div>
              {s.description ? <p className="mt-1 max-w-[62ch] text-[14.5px] text-[#6b645c]">{s.description}</p> : null}
              <ul className={gridClass}>
                {s.products.map((p, index) => (
                  // Solo las primeras fotos visibles cargan con prioridad.
                  <ProductCard
                    key={p.id}
                    product={p}
                    links={links}
                    eager={sectionIndex === 0 && index < 4}
                    cardStyle={settings.cards}
                    layout={settings.catalog.layout}
                    compact={compact}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}
