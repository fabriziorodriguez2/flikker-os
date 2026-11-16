"use client";

import { useEffect, useState } from "react";
import { Check, Minus, Plus } from "lucide-react";
import { useCart } from "../../cart/cart-context";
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
 * C3.1: si la tienda tiene carrito (en C3.1, solo la vista previa en modo
 * demostración), se elige la cantidad y se agrega. El precio y el total los
 * calcula el backend con la cantidad. Con `?editar={clave}` en la URL, el
 * panel abre la línea del carrito para cambiarla.
 * Sin carrito, NO hay botón de compra: solo un aviso de que los pedidos
 * online todavía no están disponibles.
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
  const cart = useCart();
  const [state, setState] = useState<SelectionState>(emptySelection);
  const [quantity, setQuantity] = useState(1);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const optionIds = selectedOptionIds(state, product);
  const { quote, loading, failed } = useQuote(quoteEndpoint, state.variantId, optionIds, 150, quantity);
  const cartReady = cart?.ready ?? false;

  // "Editar" desde el carrito: se abre con la elección de esa línea.
  useEffect(() => {
    if (!cart || !cartReady) return;
    const key = new URLSearchParams(window.location.search).get("editar");
    const line = key ? cart.state.lines.find((l) => l.key === key && l.productId === product.id) : null;
    if (!line) return;
    const options: Record<string, string[]> = {};
    for (const g of product.modifierGroups) {
      const ids = g.options.filter((o) => line.optionIds.includes(o.id)).map((o) => o.id);
      if (ids.length) options[g.id] = ids;
    }
    setState({ variantId: product.variants.some((v) => v.id === line.variantId) ? line.variantId : null, options });
    setQuantity(line.quantity);
    setEditKey(line.key);
    // Solo cuando el carrito terminó de cargar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartReady]);

  function addToCart() {
    if (!cart || !quote?.ok) return;
    const line = {
      productId: product.id,
      slug: product.slug,
      variantId: state.variantId,
      optionIds,
      quantity,
      seen: { name: product.name, unitPrice: quote.unitPrice, currency: quote.currency },
    };
    const error = editKey ? cart.replace(editKey, line) : cart.add(line);
    if (error === "MAX_LINES") {
      setNotice("Tu carrito llegó al máximo de 30 productos distintos.");
      return;
    }
    setNotice(error === "MAX_UNITS" ? "Llegaste al máximo de unidades del carrito: agregamos las que entraban." : null);
    if (editKey) {
      setEditKey(null);
      window.history.replaceState(null, "", window.location.pathname);
    }
    cart.setOpen(true);
  }
  const missing = missingSteps(state, product);
  const currency = product.currency;
  const touched = Boolean(state.variantId) || optionIds.length > 0;
  // Errores que no son "falta elegir" (agotado, grupo imposible, máximo).
  const blocking = (quote?.errors ?? []).filter(
    (e) => !["VARIANT_REQUIRED", "GROUP_MIN"].includes(e.code),
  );
  const totalText = quote ? formatMoney(cart ? quote.total : quote.unitPrice, quote.currency) : null;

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
              {cart && quantity > 1 ? `Total · ${quantity} unidades` : quote?.complete ? "Precio final" : "Precio"}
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
        {cart ? (
          <div className="mx-auto mt-3 flex max-w-[1200px] items-center gap-3 lg:mt-4">
            <div className="inline-flex shrink-0 items-center rounded-full bg-[var(--sf-surface)] ring-1 ring-black/[0.1]">
              <button
                type="button"
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                disabled={quantity <= 1}
                aria-label="Una unidad menos"
                className="flex h-11 w-11 items-center justify-center rounded-full disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]"
              >
                <Minus className="h-4 w-4" aria-hidden="true" />
              </button>
              <span className="min-w-7 text-center text-[15px] font-semibold tabular-nums" aria-live="polite">
                <span className="sr-only">Cantidad: </span>
                {quantity}
              </span>
              <button
                type="button"
                onClick={() => setQuantity((q) => Math.min(99, q + 1))}
                disabled={quantity >= 99}
                aria-label="Una unidad más"
                className="flex h-11 w-11 items-center justify-center rounded-full disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <button
              type="button"
              onClick={addToCart}
              disabled={!quote?.ok || loading}
              className="h-12 min-w-0 flex-1 rounded-full bg-[var(--sf-accent)] px-4 text-[15px] font-semibold text-[var(--sf-on-accent)] transition disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-2"
            >
              {editKey ? "Guardar cambios" : "Agregar al carrito"}
            </button>
          </div>
        ) : onAdd && quote?.ok ? (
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
        {cart && (notice || editKey) ? (
          <p role="status" className="mx-auto mt-2 max-w-[1200px] text-[12.5px] text-[#5e574f]">
            {notice ?? "Estás editando un producto de tu carrito."}
          </p>
        ) : null}
      </div>
    </div>
  );
}
