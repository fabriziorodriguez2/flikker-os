"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import type { PublicQuote, StorefrontProductDetail } from "../../contract";
import { deltaLabel, formatMoney } from "../../format";
import {
  atMax,
  emptySelection,
  isSingle,
  missingSteps,
  selectedOptionIds,
  selectVariant,
  toggleOption,
  type SelectionState,
} from "../../selection";
import { useQuote } from "../../use-quote";

/**
 * Elegir variante y adicionales, con el precio que calcula el backend.
 *
 * Preparado para C3: `onAdd` recibe la selección y la cotización válida.
 * Hoy nadie lo pasa, así que NO se muestra ningún botón de compra: solo un
 * aviso claro de que los pedidos online todavía no están disponibles.
 */
export default function SelectionPanel({
  product,
  storeName,
  quoteEndpoint,
  onAdd,
}: {
  product: StorefrontProductDetail;
  storeName: string;
  quoteEndpoint: string;
  onAdd?: (selection: { variantId: string | null; optionIds: string[] }, quote: PublicQuote) => void;
}) {
  const [state, setState] = useState<SelectionState>(emptySelection);
  const optionIds = selectedOptionIds(state, product);
  const { quote, loading, failed } = useQuote(quoteEndpoint, state.variantId, optionIds);
  const missing = missingSteps(state, product);
  const currency = product.currency;
  const touched = Boolean(state.variantId) || optionIds.length > 0;
  // Errores que no son "falta elegir" (agotado, grupo imposible, máximo).
  const blocking = (quote?.errors ?? []).filter(
    (e) => !["VARIANT_REQUIRED", "GROUP_MIN"].includes(e.code),
  );
  const totalText = quote ? formatMoney(quote.unitPrice, quote.currency) : null;

  return (
    <div className="space-y-7">
      {product.hasVariants && product.variants.length ? (
        <fieldset>
          <legend className="flex w-full items-baseline justify-between gap-3">
            <span className="text-[15px] font-semibold">{product.variantAxis ?? "Opciones"}</span>
            <span className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[#6b645c]">Obligatorio</span>
          </legend>
          <div className="mt-3 flex flex-wrap gap-2">
            {product.variants.map((v) => {
              const checked = state.variantId === v.id;
              return (
                <label
                  key={v.id}
                  className={`relative inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full px-4 text-[14px] font-semibold ring-1 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--sf-accent)] ${
                    !v.available
                      ? "cursor-not-allowed bg-black/[0.03] text-[#a39a90] ring-black/[0.06]"
                      : checked
                        ? "bg-[var(--sf-accent)] text-[var(--sf-on-accent)] ring-[var(--sf-accent)]"
                        : "bg-[var(--sf-surface)] text-[#2b2620] ring-black/[0.1] hover:ring-black/25"
                  }`}
                >
                  <input
                    type="radio"
                    name={`variant-${product.id}`}
                    value={v.id}
                    checked={checked}
                    disabled={!v.available}
                    onChange={() => setState((s) => selectVariant(s, product, v.id))}
                    className="sr-only"
                  />
                  <span className={!v.available ? "line-through decoration-1" : ""}>{v.name}</span>
                  <span className={`tabular-nums font-medium ${checked ? "opacity-90" : "text-[#6b645c]"}`}>
                    {v.available ? formatMoney(v.price, currency) : "Agotado"}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : null}

      {product.modifierGroups.map((g) => {
        const single = isSingle(g);
        const chosen = state.options[g.id] ?? [];
        const full = atMax(state, g);
        return (
          <fieldset key={g.id}>
            <legend className="flex w-full items-baseline justify-between gap-3">
              <span className="text-[15px] font-semibold">{g.name}</span>
              <span
                className={`shrink-0 text-[12px] font-semibold uppercase tracking-[0.08em] ${
                  g.required ? "text-[var(--sf-accent-ink)]" : "text-[#6b645c]"
                }`}
              >
                {g.required ? `Obligatorio · ${g.rule}` : g.rule}
              </span>
            </legend>
            {g.description ? <p className="mt-1 text-[13.5px] text-[#6b645c]">{g.description}</p> : null}
            <div className="mt-3 divide-y divide-black/[0.06] overflow-hidden rounded-[18px] bg-[var(--sf-surface)] ring-1 ring-black/[0.07]">
              {g.options.map((o) => {
                const checked = chosen.includes(o.id);
                const disabled = !o.available || (!checked && full);
                const delta = deltaLabel(o.priceDelta, currency);
                return (
                  <label
                    key={o.id}
                    className={`flex min-h-12 items-center gap-3 px-4 py-2.5 text-[14.5px] has-[:focus-visible]:bg-[var(--sf-accent-soft)] ${
                      disabled ? "cursor-not-allowed text-[#a39a90]" : "cursor-pointer hover:bg-black/[0.02]"
                    }`}
                  >
                    <input
                      type={single ? "radio" : "checkbox"}
                      name={`group-${g.id}`}
                      value={o.id}
                      checked={checked}
                      disabled={disabled}
                      onChange={() => setState((s) => toggleOption(s, g, o.id))}
                      className="peer sr-only"
                    />
                    <span
                      aria-hidden="true"
                      className={`flex h-5 w-5 shrink-0 items-center justify-center border transition-colors ${
                        single ? "rounded-full" : "rounded-[6px]"
                      } ${
                        checked
                          ? "border-[var(--sf-accent)] bg-[var(--sf-accent)] text-[var(--sf-on-accent)]"
                          : disabled
                            ? "border-black/10 bg-black/[0.03]"
                            : "border-black/25 bg-[var(--sf-surface)]"
                      }`}
                    >
                      {checked ? (
                        single ? (
                          <span className="h-2 w-2 rounded-full bg-[var(--sf-on-accent)]" />
                        ) : (
                          <Check className="h-3.5 w-3.5" strokeWidth={3} />
                        )
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1">{o.name}</span>
                    <span className="shrink-0 text-[13.5px] tabular-nums text-[#6b645c]">
                      {!o.available ? "Agotado" : delta ?? ""}
                    </span>
                  </label>
                );
              })}
            </div>
            {full ? (
              <p className="mt-2 text-[12.5px] text-[#6b645c]">Llegaste al máximo de {g.maxSelect} en este grupo.</p>
            ) : null}
          </fieldset>
        );
      })}

      {/* Resumen: fijo abajo en el celular, al pie del panel en escritorio. */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-black/[0.08] bg-[var(--sf-bg)]/95 px-4 pb-[max(env(safe-area-inset-bottom),12px)] pt-3 backdrop-blur-md lg:static lg:z-auto lg:mt-2 lg:rounded-[22px] lg:border-0 lg:bg-[var(--sf-surface)] lg:p-5 lg:ring-1 lg:ring-black/[0.07] lg:backdrop-blur-none">
        <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-4 lg:block">
          <div className="min-w-0">
            <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[#6b645c]">
              {quote?.complete ? "Precio final" : "Precio"}
            </p>
            <p
              aria-live="polite"
              aria-busy={loading}
              className={`sf-display text-[26px] font-semibold tabular-nums tracking-[-0.02em] transition-opacity ${
                loading ? "opacity-60" : ""
              }`}
            >
              {totalText ?? "—"}
            </p>
          </div>
          <div className="min-w-0 text-right lg:mt-3 lg:text-left">
            {failed ? (
              <p className="text-[13px] text-[#9a3412]">No pudimos calcular el precio. Probá de nuevo.</p>
            ) : blocking.length ? (
              <p className="text-[13px] font-medium text-[#9a3412]">{blocking[0].message}</p>
            ) : missing.length ? (
              <p className="text-[13px] text-[#5e574f]">
                {touched ? "Falta: " : ""}
                {missing.join(" · ")}
              </p>
            ) : quote?.ok ? (
              <p className="text-[13px] font-medium text-emerald-800">Tu selección está completa.</p>
            ) : null}
          </div>
        </div>
        {onAdd && quote?.ok ? (
          <button
            type="button"
            onClick={() => onAdd({ variantId: state.variantId, optionIds }, quote)}
            className="mt-4 hidden h-12 w-full rounded-full bg-[var(--sf-accent)] text-[15px] font-semibold text-[var(--sf-on-accent)] lg:block"
          >
            Agregar
          </button>
        ) : (
          <p className="mx-auto mt-2 hidden max-w-[1200px] rounded-[14px] bg-[var(--sf-accent-soft)] px-3.5 py-2.5 text-[13px] leading-snug text-[#3b352e] lg:mt-4 lg:block">
            Los pedidos online de {storeName} van a estar disponibles muy pronto. Por ahora podés ver precios y
            opciones.
          </p>
        )}
      </div>
    </div>
  );
}
