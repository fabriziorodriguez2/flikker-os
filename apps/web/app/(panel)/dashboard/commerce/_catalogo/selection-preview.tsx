"use client";

import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { CATALOG, commerceRequest } from "./catalog-api";
import { formatMoney, toggleOption, type ProductDetail, type Quote } from "./catalog-format";

/**
 * Vista previa interactiva: el dueño elige variante y adicionales como lo
 * haría un cliente, y el precio lo calcula el backend (el mismo cálculo que
 * usará el checkout). No agrega nada a ningún carrito.
 */
export default function SelectionPreview({ product }: { product: ProductDetail }) {
  const variants = (product.variants ?? []).filter((v) => !v.archived);
  const groups = (product.modifierGroups ?? []).filter((g) => !g.archived);
  const [variantId, setVariantId] = useState<string | null>(null);
  const [optionIds, setOptionIds] = useState<string[]>([]);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [loading, setLoading] = useState(false);
  const signature = `${product.id}:${product.version}:${variants.map((v) => `${v.id}${v.version}`).join()}:${groups.map((g) => `${g.id}${g.version}`).join()}`;

  // Si cambia el producto (variantes o grupos), se descarta lo que ya no existe.
  useEffect(() => {
    setVariantId((v) => (v && variants.some((x) => x.id === v) ? v : null));
    setOptionIds((ids) => ids.filter((id) => groups.some((g) => g.options.some((o) => o.id === id))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      setLoading(true);
      commerceRequest<Quote>(`${CATALOG}/products/${product.id}/quote`, {
        method: "POST",
        body: { variantId: product.hasVariants ? variantId : null, optionIds },
      })
        .then((q) => {
          if (!cancelled) setQuote(q);
        })
        .catch(() => {
          if (!cancelled) setQuote(null);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [product.id, product.hasVariants, variantId, optionIds, signature]);

  const missing = (quote?.errors ?? []).filter((e) => ["VARIANT_REQUIRED", "GROUP_MIN", "GROUP_MAX"].includes(e.code));
  const blocking = (quote?.errors ?? []).filter((e) => !["VARIANT_REQUIRED", "GROUP_MIN", "GROUP_MAX", "PRODUCT_UNAVAILABLE"].includes(e.code));

  return (
    <div className="space-y-4 p-4">
      {product.hasVariants && variants.length ? (
        <fieldset>
          <legend className="text-sm font-semibold text-[color:var(--panel-text)]">
            {product.variantAxis?.name ?? "Variante"} <span className="font-normal text-[color:var(--panel-text-muted)]">· Elegí 1</span>
          </legend>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {variants.map((v) => (
              <button
                key={v.id}
                type="button"
                aria-pressed={variantId === v.id}
                disabled={!v.available}
                onClick={() => setVariantId(variantId === v.id ? null : v.id)}
                className={`rounded-full border px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${variantId === v.id ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent)] text-white" : "border-[color:var(--panel-border)] text-[color:var(--panel-text)] hover:border-[color:var(--panel-border-strong)]"}`}
              >
                {v.name} · {formatMoney(v.price, product.currency)}
                {!v.available ? " · Agotado" : ""}
              </button>
            ))}
          </div>
        </fieldset>
      ) : null}

      {groups.map((g) => {
        const chosen = optionIds.filter((id) => g.options.some((o) => o.id === id)).length;
        return (
          <fieldset key={g.id}>
            <legend className="text-sm font-semibold text-[color:var(--panel-text)]">
              {g.name} <span className="font-normal text-[color:var(--panel-text-muted)]">· {g.rule}</span>
            </legend>
            <ul className="mt-1.5 space-y-1">
              {g.options.map((o) => {
                const checked = optionIds.includes(o.id);
                const atMax = !checked && g.maxSelect > 1 && chosen >= g.maxSelect;
                return (
                  <li key={o.id}>
                    <label className={`flex items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-sm ${o.available ? "hover:bg-[color:var(--panel-surface-muted)]" : "opacity-55"}`}>
                      <span className="flex items-center gap-2">
                        <input
                          type={g.maxSelect === 1 ? "radio" : "checkbox"}
                          name={`preview-${g.id}`}
                          checked={checked}
                          disabled={!o.available || atMax}
                          onChange={() => setOptionIds((ids) => toggleOption(ids, g, o.id))}
                          onClick={() => {
                            // Un radio ya elegido se puede soltar si el grupo es opcional.
                            if (checked && g.maxSelect === 1 && g.minSelect === 0) setOptionIds((ids) => ids.filter((id) => id !== o.id));
                          }}
                          className="h-4 w-4 accent-[color:var(--panel-accent)]"
                        />
                        <span className="text-[color:var(--panel-text)]">{o.name}</span>
                        {!o.available ? <span className="text-xs text-[color:var(--panel-text-muted)]">Agotado</span> : null}
                      </span>
                      {o.priceDelta !== "0.00" ? (
                        <span className="text-xs text-[color:var(--panel-text-secondary)]">+{formatMoney(o.priceDelta, product.currency)}</span>
                      ) : null}
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        );
      })}

      <div className="border-t border-[color:var(--panel-border)] pt-3">
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-[color:var(--panel-text-secondary)]">Total</span>
          <span className="flex items-center gap-2 text-lg font-semibold text-[color:var(--panel-text)]" aria-live="polite">
            {loading ? <LoaderCircle className="h-4 w-4 animate-spin text-[color:var(--panel-text-muted)]" aria-hidden="true" /> : null}
            {quote ? formatMoney(quote.unitPrice, quote.currency) : "—"}
          </span>
        </div>
        {quote && product.hasVariants && !variantId ? (
          <p className="text-right text-xs text-[color:var(--panel-text-muted)]">desde, hasta elegir {product.variantAxis?.name?.toLowerCase() ?? "variante"}</p>
        ) : null}
        {missing.length ? (
          <ul className="mt-2 space-y-0.5 text-xs text-[color:var(--panel-text-secondary)]">
            {missing.map((e) => (
              <li key={`${e.code}-${e.groupId ?? ""}`}>• {e.message}</li>
            ))}
          </ul>
        ) : quote?.complete ? (
          <p className="mt-2 text-xs text-[color:var(--panel-success-text)]">Selección completa.</p>
        ) : null}
        {blocking.length ? (
          <ul className="mt-2 space-y-0.5 text-xs text-[color:var(--panel-warning-text)]">
            {blocking.map((e, i) => (
              <li key={`${e.code}-${i}`}>• {e.message}</li>
            ))}
          </ul>
        ) : null}
        <p className="mt-3 text-[11px] text-[color:var(--panel-text-muted)]">Vista previa: no agrega al carrito ni crea pedidos. Usa lo guardado.</p>
      </div>
    </div>
  );
}
